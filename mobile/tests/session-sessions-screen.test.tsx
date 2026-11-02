/**
 * [INPUT]: 依赖 store/sessions 的注入点与 SessionsScreen，用假 ACP 客户端代替真设备。
 * [OUTPUT]: 覆盖按天分组渲染、行内元信息、状态文案、空态、断线黄条与错误重试。
 * [POS]: 任务列表页的回归；不连真实设备，时间基于本机自然日构造。
 * [PROTOCOL]: 行结构对照 .monkeyai 原型 05；分组规则见 tests/session-groups.test.ts。
 */

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import React from 'react';

// 头部用 useSafeAreaInsets 自己排版；测试里没有 SafeAreaProvider，用官方 mock
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import ReactTestRenderer from 'react-test-renderer';

import { ApiError } from '../src/api/http';
import SessionsScreen, {
  STATUS_TEXT,
  relativeTime,
  sessionMeta,
  sessionMetaParts,
  sessionSubtitle,
  sessionTitle,
} from '../src/screens/SessionsScreen';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { saveSessions } from '../src/store/archive';
import {
  resetUIForTests,
  setSessionGroupCollapsed,
  uiSnapshot,
} from '../src/store/ui';
import { archiveScopeFor, setDeviceSource } from '../src/store/devices';
import {
  SESSION_LIST_REFRESH_MS,
  resetSessionsForTests,
  setSessionRuntimeDeps,
  useSessions,
} from '../src/store/sessions';
import type { AcpClient, SessionService } from '../src/services';
import type { SessionStatus, SessionSummary } from '../src/types';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const NOW = Date.parse('2026-10-25T15:20:00Z');

/** 本机时区里「今天 + offset 天」的某个整点；不用 UTC，避免跨时区错一天。 */
function atDay(offset: number, hour = 12): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: '8536ba0b-9f69-424d-a62f-0289b1ae4bf7',
    title: '帮我改个 bug',
    cwd: 'C:\\work',
    updatedAt: '2026-10-25T15:14:30.823Z',
    status: 'idle',
    isDefaultWorkspace: true,
    ...overrides,
  };
}

/** 渲染树里是否出现某个 testID。 */
function has(tree: ReactTestRenderer.ReactTestRenderer, testID: string): boolean {
  return tree.root.findAll(node => node.props.testID === testID).length > 0;
}

function flatten(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
  }
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  for (const node of tree.root.findAllByType('Text' as never)) {
    flatten(node.props.children, out);
  }
  return out;
}

/** 点带 testID 的节点（取真正挂了 onPress 的那一层）。 */
async function tap(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const node = tree.root.find(
    item => item.props.testID === testID && typeof item.props.onPress === 'function',
  );
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
}

function fakeClient(phase: AcpClient['phase']): AcpClient {
  return {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase,
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: phase() }),
    capabilities: () => ({}),
    request: jest.fn(async () => ({})) as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
}

let tree: ReactTestRenderer.ReactTestRenderer | null = null;

beforeEach(async () => {
  resetSessionsForTests();
  // 折叠状态存在偏好里，跨用例会互相影响
  resetUIForTests();
  // 缓存跨用例共享一份 AsyncStorage，不清会让上一个用例的列表漏进来
  await AsyncStorage.clear();
});

afterEach(() => {
  if (tree) {
    ReactTestRenderer.act(() => tree?.unmount());
    tree = null;
  }
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
});

function install(
  sessions: SessionSummary[] | Error,
  phase: AcpClient['phase'] = () => 'ready',
): SessionService {
  const service: SessionService = {
    list: jest.fn(async () => {
      if (sessions instanceof Error) throw sessions;
      return sessions;
    }),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({ messages: [], toolCalls: {}, olderCursor: null })),
    newer: jest.fn(async () => ({ messages: [], toolCalls: {}, newerCursor: null })),
    setMode: jest.fn(async () => 'default'),
  };
  setSessionRuntimeDeps({
    createClient: () => fakeClient(phase),
    createService: () => service,
    createWriter: () => new SessionWriter({ client: fakeClient(phase) }),
    createModels: () => new ModelService({ client: fakeClient(phase) }),
  });
  return service;
}

async function render(
  onOpenSession = jest.fn(),
  machineId = MACHINE,
  remoteAccessDisabled = false,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SessionsScreen
        machineId={machineId}
        onOpenSession={onOpenSession}
        remoteAccessDisabled={remoteAccessDisabled}
      />,
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree!;
}

describe('文案纯函数', () => {
  it('相对时间按分/小时/天归档', () => {
    expect(relativeTime('2026-10-25T15:19:50Z', NOW)).toBe('刚刚');
    expect(relativeTime('2026-10-25T15:14:00Z', NOW)).toBe('6 分钟前');
    expect(relativeTime('2026-10-25T13:20:00Z', NOW)).toBe('2 小时前');
    expect(relativeTime('2026-10-23T15:20:00Z', NOW)).toBe('2 天前');
    expect(relativeTime('2026-08-01T15:20:00Z', NOW)).toBe('2026-08-01');
  });

  it('非法时间不显示 Invalid Date', () => {
    expect(relativeTime('oops', NOW)).toBe('');
  });

  it('五个状态映射到原型里的四种语气', () => {
    const expected: Record<SessionStatus, string> = {
      created: '空闲',
      running: '运行中',
      idle: '已完成',
      interrupted: '已中断',
      error: '出错',
    };
    for (const [status, text] of Object.entries(expected)) {
      expect(STATUS_TEXT[status as SessionStatus]).toBe(text);
    }
  });

  it('元信息是「项目名 状态 · 时间」：项目与状态之间不留分隔点', () => {
    expect(sessionMetaParts(summary(), NOW)).toEqual({
      project: 'work',
      time: '5 分钟前',
      status: '已完成',
    });
    // 状态自带彩色圆点，项目与状态之间只用空格分界
    expect(sessionMeta(summary(), NOW)).toBe('work 已完成 · 5 分钟前');
  });

  it('cwd 为空时省略项目段，不会以分隔点开头', () => {
    const emptyCwd = summary({ cwd: '', updatedAt: '2026-10-25T15:14:00Z' });
    expect(sessionMetaParts(emptyCwd, NOW).project).toBeNull();
    expect(sessionMeta(emptyCwd, NOW)).toBe('已完成 · 6 分钟前');
    expect(sessionMeta(emptyCwd, NOW).startsWith('·')).toBe(false);

    const slashOnly = summary({ cwd: '/', updatedAt: '2026-10-25T15:14:00Z' });
    expect(sessionMeta(slashOnly, NOW)).toBe('已完成 · 6 分钟前');
  });

  it('时间非法时只剩项目名与状态，也不是以分隔点结尾', () => {
    expect(sessionMeta(summary({ updatedAt: 'oops' }), NOW)).toBe('work 已完成');
  });

  it('旧副标题是「状态 · 时间」，缺时间时只留状态', () => {
    expect(sessionSubtitle(summary({ status: 'running' }), NOW)).toBe('运行中 · 5 分钟前');
    expect(sessionSubtitle(summary({ updatedAt: '', status: 'error' }), NOW)).toBe('出错');
  });

  it('空标题用占位', () => {
    expect(sessionTitle(summary({ title: null }))).toBe('未命名会话');
    expect(sessionTitle(summary({ title: '   ' }))).toBe('未命名会话');
  });
});

describe('SessionsScreen', () => {
  it('渲染列表，按时间分组；更早默认收起，点组头才展开', async () => {
    install([
      summary({ sessionId: 't1', title: '今天的任务', updatedAt: atDay(0) }),
      summary({ sessionId: 't2', title: '今天第二个', updatedAt: atDay(0, 9) }),
      summary({ sessionId: 'y1', title: '昨天的任务', updatedAt: atDay(-1) }),
      // 40 天前一定落在更早组，不受今天是周几/几号影响
      summary({ sessionId: 'e1', title: '更早的任务', updatedAt: atDay(-40) }),
    ]);
    const rendered = await render();

    expect(has(rendered, 'sessions-list')).toBe(true);
    expect(has(rendered, 'session-group-today')).toBe(true);
    expect(has(rendered, 'session-group-yesterday')).toBe(true);
    expect(has(rendered, 'session-group-earlier')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['今天', '昨天', '更早', '2 个任务', '1 个任务']),
    );
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['今天的任务', '今天第二个', '昨天的任务']),
    );

    // 更早组默认收起：组头在，行不在
    expect(texts(rendered)).not.toContain('更早的任务');

    await tap(rendered, 'session-group-toggle-earlier');
    expect(texts(rendered)).toContain('更早的任务');

    // 再点一次收回去
    await tap(rendered, 'session-group-toggle-earlier');
    expect(texts(rendered)).not.toContain('更早的任务');
  });

  it('折叠状态记在本机偏好里，重新挂载后仍然收起', async () => {
    install([
      summary({ sessionId: 't1', title: '今天的任务', updatedAt: atDay(0) }),
      summary({ sessionId: 'y1', title: '昨天的任务', updatedAt: atDay(-1) }),
    ]);
    const rendered = await render();

    // 收起「今天」
    await tap(rendered, 'session-group-toggle-today');
    expect(texts(rendered)).not.toContain('今天的任务');
    expect(uiSnapshot().sessionGroupsCollapsed.today).toBe(true);

    // 卸载再挂载，等于用户离开这一页又回来
    ReactTestRenderer.act(() => rendered.unmount());
    const again = await render();
    expect(texts(again)).not.toContain('今天的任务');
    expect(texts(again)).toContain('昨天的任务');

    // 再点一次展开，偏好跟着改回来
    await tap(again, 'session-group-toggle-today');
    expect(texts(again)).toContain('今天的任务');
    expect(uiSnapshot().sessionGroupsCollapsed.today).toBe(false);
  });

  it('所有分组都收着时，自动展开第一组', async () => {
    install([
      summary({ sessionId: 't1', title: '今天的任务', updatedAt: atDay(0) }),
      summary({ sessionId: 'y1', title: '昨天的任务', updatedAt: atDay(-1) }),
    ]);
    // 先把两组都收起来：相当于上次关掉 App 前用户手动折叠的状态
    setSessionGroupCollapsed('today', true);
    setSessionGroupCollapsed('yesterday', true);

    const rendered = await render();

    // 第一组被打开，任务行重新出现；第二组仍按用户的偏好收着
    expect(texts(rendered)).toContain('今天的任务');
    expect(texts(rendered)).not.toContain('昨天的任务');
    expect(uiSnapshot().sessionGroupsCollapsed.today).toBe(false);
    expect(uiSnapshot().sessionGroupsCollapsed.yesterday).toBe(true);
  });

  it('自动展开后用户再折叠，不会被再次掰开', async () => {
    install([
      summary({ sessionId: 't1', title: '今天的任务', updatedAt: atDay(0) }),
      summary({ sessionId: 'y1', title: '昨天的任务', updatedAt: atDay(-1) }),
    ]);
    setSessionGroupCollapsed('today', true);
    setSessionGroupCollapsed('yesterday', true);

    const rendered = await render();
    expect(texts(rendered)).toContain('今天的任务');

    // 用户亲手收起：这是明确动作，不该被自动规则覆盖
    await tap(rendered, 'session-group-toggle-today');
    expect(texts(rendered)).not.toContain('今天的任务');
    expect(uiSnapshot().sessionGroupsCollapsed.today).toBe(true);
  });

  it('行内是「项目名 · 时间 · 状态」，且不画右侧 chevron', async () => {
    install([
      summary({
        sessionId: 'row',
        title: '修复登录态失效后无限重定向的问题',
        cwd: '/data/dev/projects/monkeyai-app',
        updatedAt: new Date().toISOString(),
        status: 'idle',
      }),
    ]);
    const rendered = await render();

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['monkeyai-app', '刚刚', '已完成']),
    );
    // 原型没有右侧箭头：列表整行可点，箭头只是噪声
    expect(has(rendered, 'icon-chevron-right')).toBe(false);
    // 状态方块内的字形来自字体图标（IconGlyph），完成态是 check
    expect(has(rendered, 'glyph-check')).toBe(true);
  });

  it('标题最多两行', async () => {
    install([summary({ sessionId: 'long', title: '很长的标题', updatedAt: atDay(0) })]);
    const rendered = await render();
    const titleNodes = rendered.root.findAll(
      node => node.props.numberOfLines === 2 && String(node.props.children) === '很长的标题',
    );
    // Text 组件与其宿主节点都会命中，断言「有这个设置」而不是精确条数
    expect(titleNodes.length).toBeGreaterThan(0);
    for (const node of titleNodes) expect(node.props.numberOfLines).toBe(2);
  });

  it('不同状态使用各自的方块图标', async () => {
    install([
      summary({ sessionId: 'run', title: '运行', status: 'running', updatedAt: atDay(0, 11) }),
      summary({ sessionId: 'done', title: '完成', status: 'idle', updatedAt: atDay(0, 10) }),
      summary({ sessionId: 'fail', title: '中断', status: 'interrupted', updatedAt: atDay(0, 9) }),
      summary({ sessionId: 'err', title: '出错', status: 'error', updatedAt: atDay(0, 8) }),
      summary({ sessionId: 'idle', title: '空闲', status: 'created', updatedAt: atDay(0, 7) }),
    ]);
    const rendered = await render();

    /*
      四种语气各一个字形：运行 = 实心圆、完成 = 对勾、中断/出错 = 叉、
      空闲 = 空心圆。同一套字体，宽度与粗细一致（手画的勾比叉窄，已换掉）。
    */
    expect(has(rendered, 'glyph-disc')).toBe(true);
    expect(has(rendered, 'glyph-check')).toBe(true);
    expect(has(rendered, 'glyph-close')).toBe(true);
    expect(has(rendered, 'glyph-circle')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['运行中', '已完成', '已中断', '出错', '空闲']),
    );
  });

  it('点整行会上抛 sessionId 与 cwd', async () => {
    install([summary({ updatedAt: atDay(0) })]);
    const onOpenSession = jest.fn();
    const rendered = await render(onOpenSession);

    const row = rendered.root.find(
      node =>
        node.props.testID === 'session-row-8536ba0b-9f69-424d-a62f-0289b1ae4bf7' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    // 标题一起上抛：对话页拿它当首屏标题，不必等 session/load 回包
    expect(onOpenSession).toHaveBeenCalledWith(
      '8536ba0b-9f69-424d-a62f-0289b1ae4bf7',
      'C:\\work',
      '帮我改个 bug',
    );
  });

  it('空列表显示空态与「点下面的 + 新建任务」', async () => {
    install([]);
    const rendered = await render();
    expect(has(rendered, 'sessions-empty')).toBe(true);
    // 「＋」是图标而不是文本，所以文案被拆成前后两段，中间夹着 icon glyph
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['还没有任务', '点下面的', '新建任务']),
    );
    expect(has(rendered, 'glyph-plus')).toBe(true);
  });

  it('没有设备时提示去电脑上开启远程访问', async () => {
    install([summary()]);
    const rendered = await render(jest.fn(), '');
    expect(has(rendered, 'sessions-no-device')).toBe(true);
    expect(has(rendered, 'sessions-list')).toBe(false);
  });

  it('断网且没有缓存时只留离线空态，黄条与空态不重复', async () => {
    const offline = new ApiError('network_error', 0, '网络不可用');
    install(offline);
    const rendered = await render();
    // T22④：两处都在说「连不上」，只保留空态这一处
    expect(has(rendered, 'sessions-offline-empty')).toBe(true);
    expect(has(rendered, 'sessions-offline-banner')).toBe(false);
    expect(has(rendered, 'sessions-retry')).toBe(false);
  });

  it('非网络错误显示原因与重试', async () => {
    const failure = new ApiError('device_offline', 0, '设备离线');
    install(failure);
    const rendered = await render();
    expect(texts(rendered)).toEqual(expect.arrayContaining(['设备离线', '重试']));
    expect(has(rendered, 'sessions-retry')).toBe(true);
  });

  it('连接重连中显示黄条', async () => {
    install([summary()], () => 'reconnecting');
    const rendered = await render();
    // 首个订阅者会把 phase 同步进 store，重连中直接出黄条
    expect(has(rendered, 'sessions-offline-banner')).toBe(true);
  });
});

describe('useSessions 钩子', () => {
  it('返回的 snapshot 带 refresh，初始无错误', async () => {
    install([summary()]);
    let snapshot: ReturnType<typeof useSessions> | null = null;

    function Probe(): null {
      snapshot = useSessions(MACHINE);
      return null;
    }

    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<Probe />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(snapshot).not.toBeNull();
    expect(snapshot!.sessions).toHaveLength(1);
    expect(snapshot!.error).toBeNull();
    expect(typeof snapshot!.refresh).toBe('function');
  });
});

describe('离线可读', () => {
  const CACHED = 'audit-cached-machine';
  const SERVER = 'https://work.chaitin.net';
  const USER = 'user-offline';

  /** 缓存按「服务器 + 用户 + 设备」隔离，写入前要先注入登录态。 */
  const scopeOf = (machineId: string): string => archiveScopeFor(machineId)!;

  beforeEach(() => {
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 't' });
  });

  afterEach(() => {
    setDeviceSource(null);
  });

  it('接口失败但有缓存时，列表仍显示上次同步的任务', async () => {
    await saveSessions(scopeOf(CACHED), [
      summary({ sessionId: 'cached-1', title: '上次看到的任务' }),
    ]);
    install(new ApiError('network_error', 0, '断网'));

    const rendered = await render(jest.fn(), CACHED);
    await ReactTestRenderer.act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(texts(rendered).join('')).toContain('上次看到的任务');
    // network_error 归「连不上服务器」，不是「设备离线」
    expect(has(rendered, 'sessions-server-banner')).toBe(true);
    expect(texts(rendered).join('')).toContain('连不上服务器');
  });

  it('离线且没有缓存时提示「当前设备离线」，不说「还没有任务」', async () => {
    install(new ApiError('network_error', 0, '断网'));

    const rendered = await render(jest.fn(), 'empty-offline-machine');
    await ReactTestRenderer.act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(has(rendered, 'sessions-offline-empty')).toBe(true);
    // 断网属于服务器侧故障，提示要让用户去查网络而不是去看电脑
    expect(texts(rendered).join('')).toContain('连不上服务器');
    expect(texts(rendered).join('')).toContain('检查网络');
  });

  it('设备明确离线时提示去看那台电脑', async () => {
    install(new ApiError('device_offline', 0, '设备离线'));
    const rendered = await render(jest.fn(), 'device-offline-machine');
    await ReactTestRenderer.act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(has(rendered, 'sessions-offline-empty')).toBe(true);
    expect(texts(rendered).join('')).toContain('当前设备离线');
  });

  it('拉到新数据后不再显示缓存条', async () => {
    install([summary()]);
    const rendered = await render();
    expect(has(rendered, 'sessions-cache-banner')).toBe(false);
    expect(has(rendered, 'sessions-server-banner')).toBe(false);
  });

  it('缓存里的会话可以点开（离线查看对话）', async () => {
    const cached = summary({ sessionId: 'cached-2', title: '离线任务' });
    await saveSessions(scopeOf(CACHED), [cached]);
    install(new ApiError('network_error', 0, '断网'));

    const onOpen = jest.fn();
    const rendered = await render(onOpen, CACHED);
    await ReactTestRenderer.act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const row = rendered.root.find(
      node =>
        node.props.testID === 'session-row-cached-2' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    expect(onOpen).toHaveBeenCalledWith('cached-2', 'C:\\work', '离线任务');
  });
});

describe('任务列表自动刷新', () => {
  it('定时静默刷新会重新拉列表，不切 loading', async () => {
    /*
      任务在电脑上跑时手机收不到推送，只能主动拉；
      silent 刷新不切 loading，用户不会看到骨架屏闪一下。
    */
    jest.useFakeTimers();
    try {
      const service = install([summary({ status: 'running' })]);
      const rendered = await render();

      expect(service.list).toHaveBeenCalledTimes(1);

      // 走完一个刷新周期
      await ReactTestRenderer.act(async () => {
        jest.advanceTimersByTime(SESSION_LIST_REFRESH_MS);
      });
      await ReactTestRenderer.act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(service.list).toHaveBeenCalledTimes(2);
      // 静默：不出现骨架屏
      expect(has(rendered, 'sessions-loading')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('关闭远程访问', () => {
  it('顶部提示「本设备已关闭远程访问」，仍可看缓存列表', async () => {
    install([summary({ sessionId: 'a', title: '缓存里的任务', updatedAt: atDay(0) })]);
    const rendered = await render(jest.fn(), MACHINE, true);

    expect(has(rendered, 'sessions-remote-disabled-banner')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['本设备已关闭远程访问，请重新开启或切换其他设备']),
    );
    // 与离线一样：列表照常显示，只是不能写
    expect(has(rendered, 'sessions-list')).toBe(true);
    expect(texts(rendered)).toContain('缓存里的任务');
  });

  it('没关远程访问时不出现这条提示', async () => {
    install([summary({ sessionId: 'a', title: '任务', updatedAt: atDay(0) })]);
    const rendered = await render();
    expect(has(rendered, 'sessions-remote-disabled-banner')).toBe(false);
  });
});
