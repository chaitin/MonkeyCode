/**
 * [INPUT]: 依赖 NewTaskScreen、store/sessions 的注入点、假的 ACP 客户端与设备/ toast 桩。
 * [OUTPUT]: 覆盖互斥选择、描述禁用态、开始任务的 cwd 与首条消息、能力/附件提示、模型行。
 * [POS]: 新建任务页（原型 06）的回归；不连真实设备。
 * 项目优先于目录；cwd 落到 session/new，描述落到 session/prompt。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React from 'react';
import { closeSheet, sheetRequest } from '../src/store/sheets';

// 顶部与底部都用安全区排版；测试里没有 SafeAreaProvider，用官方 mock
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

// 模型目录直接来自服务端；本页测试不建 HTTP，给一份固定的账号目录
jest.mock('../src/store/models', () => ({
  useModelCatalog: () => ({
    models: [
      {
        id: 'm-1',
        modelId: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        protocol: 'anthropic',
        baseUrl: 'https://example.invalid/v1',
        baseUrlKnown: true,
        apiKeyConfigured: true,
        contextWindow: 200_000,
        maxOutputTokens: 8192,
        supportsVision: false,
        supportsReasoning: false,
        ownership: 'system',
        ownerUserId: null,
        mine: false,
      },
    ],
    loading: false,
    ready: true,
    error: null,
    reload: async () => undefined,
  }),
}));

/*
  未读集合直接给：本用例只关心「标注是否显示、是否影响顺序」，
  真实游标口径由 tests/task-home.test.ts 覆盖。
*/
const mockUnread = { ids: new Set<string>() };
jest.mock('../src/store/task-reads', () => {
  const actual = jest.requireActual('../src/store/task-reads');
  return { ...actual, useUnreadTasks: () => mockUnread.ids };
});

// 设备名来自设备目录；测试里直接给一台固定的机器，避免走网络
jest.mock('../src/store/devices', () => {
  const actual = jest.requireActual('../src/store/devices');
  return {
    ...actual,
    useDevices: () => ({
      devices: [
        {
          machineId: '82bd4951-1fee-4689-aed4-6e57de26567a',
          displayName: '工作机 MacBook Pro',
          platform: 'darwin',
          arch: 'arm64',
          deploymentMode: '',
          status: 'online',
          accessState: 'enabled',
          executionSupported: true,
          compatible: true,
          lastSeenAt: null,
          availability: 'available',
        },
      ],
      loading: false,
      error: null,
      stale: false,
      updatedAt: 1,
      refresh: async () => undefined,
    }),
  };
});

import ReactTestRenderer from 'react-test-renderer';
import { AppState, Platform, StyleSheet, TextInput } from 'react-native';
import { makeTheme } from '../src/ui/theme';
import { appName } from '../src/lib/app-name';
import { getHomeGreeting, getHomeHeadline } from '../src/lib/task-home';
import { ScreenNav, ScreenTitle } from '../src/components/ScreenHeader';
import { HeaderBackdrop } from '../src/components/HeaderBackdrop';
import { ComposerBackdropFrame } from '../src/ui/app-design';
import { ActivityGlyph } from '../src/components/ActivityGlyph';
import { TaskHomeContent } from '../src/components/TaskHomeContent';

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import NewTaskScreen, {
  DESCRIPTION_PLACEHOLDER,
  modelSubtitle,
  resolveCwd,
  type NewTaskScreenProps,
} from '../src/screens/NewTaskScreen';
import { formatContextWindow } from '../src/lib/model-text';
import {
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';
import type { PendingAttachment } from '../src/upload/attachments';
import { showToast } from '../src/ui/toast';
import type { AcpClient, SessionService } from '../src/services';
import type { SessionSummary } from '../src/types';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const PROJECT = {
  id: 'p-1',
  name: 'monkeyai-app',
  cwd: '/data/dev/projects/ct/inno/monkeyai-app',
};
const DIRECTORY = '/data/dev/projects/ct/inno';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

let calls: Call[] = [];
let tree: ReactTestRenderer.ReactTestRenderer | null = null;

/** 造一个只应答本页用到的方法的客户端。 */
function installClient(failing = false): AcpClient {
  calls = [];
  let sessionSeq = 0;
  const client = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready' as const,
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' as const }),
    capabilities: () => ({}),
    request: jest.fn(async (method: string, params?: unknown) => {
      const recorded = {
        method,
        params: (params ?? {}) as Record<string, unknown>,
      };
      calls.push(recorded);
      if (method === '_monkeyai/config/get') {
        return {
          models: {
            default_model_id: 'm-1',
            all: [
              {
                id: 'm-1',
                display_name: 'Claude Sonnet 4.5',
                context_window_tokens: 200_000,
                kind: 'text',
              },
            ],
            thinking: {},
          },
        };
      }
      if (method === 'session/new') {
        if (failing) throw new Error('session is busy');
        sessionSeq += 1;
        return {
          sessionId: `new-${sessionSeq}`,
          _meta: { cwd: recorded.params.cwd },
        };
      }
      if (method === 'session/prompt') {
        return { stopReason: 'end_turn' };
      }
      return {};
    }) as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
  return client;
}

function install(failing = false, sessions: SessionSummary[] = []): AcpClient {
  const client = installClient(failing);
  const service: SessionService = {
    list: jest.fn(async () => sessions),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    setMode: jest.fn(async () => 'auto'),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
    })),
    newer: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      newerCursor: null,
    })),
  };
  setSessionRuntimeDeps({
    createClient: () => client,
    createService: () => service,
    createWriter: (_machineId, next) => new SessionWriter({ client: next }),
    createModels: (_machineId, next) => new ModelService({ client: next }),
  });
  return client;
}

async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
}

function byTestId(testID: string): ReactTestRenderer.ReactTestInstance[] {
  if (!tree) throw new Error('尚未渲染');
  return tree.root.findAll(node => node.props.testID === testID);
}

function pressable(testID: string): ReactTestRenderer.ReactTestInstance {
  const found = byTestId(testID).find(
    node => typeof node.props.onPress === 'function',
  );
  if (!found) throw new Error(`找不到可点击节点 ${testID}`);
  return found;
}

function disabled(testID: string): boolean {
  return byTestId(testID).some(
    node => node.props.accessibilityState?.disabled === true,
  );
}

function texts(): string[] {
  if (!tree) return [];
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
    }
  };
  for (const node of tree.root.findAllByType('Text' as never)) {
    walk(node.props.children);
  }
  return out;
}

type Handlers = {
  onOpenSession: jest.Mock;
  onBack: jest.Mock;
  onPickProject: jest.Mock;
  onPickDirectory: jest.Mock;
  onClearPick: jest.Mock;
  onCreated: jest.Mock;
  onDraftChange: jest.Mock;
  onAttachmentsChange: jest.Mock;
};

async function render(
  props: Partial<NewTaskScreenProps> = {},
): Promise<Handlers> {
  const handlers: Handlers = {
    onOpenSession: jest.fn(),
    onBack: jest.fn(),
    onPickProject: jest.fn(),
    onPickDirectory: jest.fn(),
    onClearPick: jest.fn(),
    onCreated: jest.fn(),
    onDraftChange: jest.fn(),
    onAttachmentsChange: jest.fn(),
  };
  /*
    描述是受控输入：草稿由 App 持有。测试里用一个薄壳模拟那份状态，
    否则 onChangeText 之后 TextInput 的 value 不会变，按钮永远是禁用的。
  */
  function Harness(): React.JSX.Element {
    const [draft, setDraft] = React.useState('');
    const [attachments, setAttachments] = React.useState<PendingAttachment[]>(
      [],
    );
    return (
      <NewTaskScreen
        machineId={MACHINE}
        draft={draft}
        attachments={attachments}
        {...handlers}
        onAttachmentsChange={next => {
          handlers.onAttachmentsChange(next);
          setAttachments(next);
        }}
        onDraftChange={next => {
          handlers.onDraftChange(next);
          setDraft(next);
        }}
        {...props}
      />
    );
  }

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<Harness />);
  });
  await flush();
  return handlers;
}

beforeEach(() => {
  resetSessionsForTests();
  mockUnread.ids = new Set();
  // Entry-point tests that do not override install() still must never use a real runtime.
  install();
  (showToast as jest.Mock).mockClear();
});

afterEach(() => {
  if (tree) {
    ReactTestRenderer.act(() => tree?.unmount());
    tree = null;
  }
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
  jest.restoreAllMocks();
});

describe('纯函数', () => {
  it('上下文窗口按 1024 折算（T32）', () => {
    // 上游写的 128K / 200K 是二进制值，显示要能对上模型卡
    expect(formatContextWindow(131_072)).toBe('128K');
    expect(formatContextWindow(204_800)).toBe('200K');
    expect(formatContextWindow(200_000)).toBe((200_000).toLocaleString());
    // 1M tokens 的真实值是 1048576，不能显示成「1.0M」
    expect(formatContextWindow(1_048_576)).toBe('1M');
    // 1.24M：1_300_000 / 1024 / 1024 ≈ 1.24 → 一位小数
    expect(formatContextWindow(1_300_000)).toBe('1.2M');
    // 小于 1024 原样取整
    expect(formatContextWindow(512)).toBe('512');
    expect(formatContextWindow(0)).toBe('');
    expect(formatContextWindow(undefined)).toBe('');
  });

  it('没有窗口信息时副标题只留「工具调用」', () => {
    expect(modelSubtitle(null)).toBe('工具调用');
    expect(
      modelSubtitle({
        id: 'm',
        displayName: 'M',
        contextWindow: 204_800,
        supportsVision: false,
        ownership: 'system',
        source: 'system',
      }),
    ).toBe('200K 上下文 · 工具调用');
  });

  it('项目优先于目录，都没有时为空串（服务端默认工作区）', () => {
    expect(resolveCwd(PROJECT, DIRECTORY)).toBe(PROJECT.cwd);
    expect(resolveCwd(undefined, DIRECTORY)).toBe(DIRECTORY);
    expect(resolveCwd(undefined, undefined)).toBe('');
  });
});

describe('NewTaskScreen 基础渲染', () => {
  it('近期任务展开输入后保留，点击继续原任务且不创建会话、不修改草稿', async () => {
    install(false, [
      {
        sessionId: 'existing-task',
        cwd: '/existing',
        title: '已有任务',
        status: 'running',
        updatedAt: new Date().toISOString(),
        isDefaultWorkspace: false,
      },
    ]);
    const handlers = await render();
    const input = byTestId('new-task-description').find(
      node => typeof node.props.onFocus === 'function',
    )!;
    await ReactTestRenderer.act(async () =>
      input.props.onFocus({ nativeEvent: {} }),
    );
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    expect(
      pressable('new-task-recent-existing-task').findAllByType(ActivityGlyph),
    ).toHaveLength(1);
    await ReactTestRenderer.act(async () =>
      pressable('new-task-recent-existing-task').props.onPress(),
    );
    expect(handlers.onOpenSession).toHaveBeenCalledWith(
      'existing-task',
      '/existing',
      '已有任务',
    );
    expect(handlers.onDraftChange).not.toHaveBeenCalled();
    expect(calls.some(call => call.method === 'session/new')).toBe(false);
  });

  it('未读只做标注、不改变顺序：更老的未读任务仍排在更新的已读任务之后', async () => {
    const now = Date.now();
    install(false, [
      {
        sessionId: 'older-unread',
        cwd: '/work',
        title: '较早的未读任务',
        status: 'idle',
        updatedAt: new Date(now - 90 * 60 * 1000).toISOString(),
        isDefaultWorkspace: false,
      },
      {
        sessionId: 'newer-read',
        cwd: '/work',
        title: '较新的已读任务',
        status: 'running',
        updatedAt: new Date(now - 60 * 1000).toISOString(),
        isDefaultWorkspace: false,
      },
    ]);
    mockUnread.ids = new Set(['older-unread']);
    await render();

    const rows = [
      ...new Set(
        tree!.root
          .findAll(
            node =>
              typeof node.props.testID === 'string' &&
              node.props.testID.startsWith('new-task-recent-') &&
              typeof node.props.onPress === 'function',
          )
          .map(node => node.props.testID as string),
      ),
    ];
    // 顺序纯按更新时间：较新的「进行中」在前，较老的未读在后
    expect(rows).toEqual([
      'new-task-recent-newer-read',
      'new-task-recent-older-unread',
    ]);
    // 未读仍要标注：只有那条未读带圆点
    expect(byTestId('new-task-unread-older-unread').length).toBeGreaterThan(0);
    expect(byTestId('new-task-unread-newer-read')).toHaveLength(0);
    expect(texts().some(text => text.includes('未读'))).toBe(true);
  });

  it('空间不足时整块隐藏近期任务，键盘收起或内容尺寸变小后恢复（T25）', async () => {    install(
      false,
      Array.from({ length: 5 }, (_, index) => ({
        sessionId: `recent-${index}`,
        cwd: '/work',
        title: `任务 ${index}`,
        status: index === 0 ? 'running' : 'idle',
        updatedAt: new Date().toISOString(),
        isDefaultWorkspace: false,
      })),
    );
    await render();
    const layout = async (testID: string, height: number) => {
      await ReactTestRenderer.act(async () => {
        byTestId(testID)
          .find(node => typeof node.props.onLayout === 'function')!
          .props.onLayout({
            nativeEvent: { layout: { x: 0, y: 0, width: 390, height } },
          });
      });
    };
    await layout('new-task-welcome-viewport', 900);
    await layout('new-task-brand-content', 130);
    await layout('new-task-recent-heading', 20);
    await layout('new-task-recent-recent-0', 58);
    const input = byTestId('new-task-description').find(
      node => typeof node.props.onFocus === 'function',
    )!;
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('保留正在编辑的草稿');
      input.props.onFocus({ nativeEvent: {} });
    });
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    expect(
      pressable('new-task-recent-recent-0').findByType(ActivityGlyph).props
        .active,
    ).toBe(true);
    expect(
      pressable('new-task-recent-recent-1').findAllByType(ActivityGlyph),
    ).toHaveLength(0);

    await layout('new-task-welcome-viewport', 220);
    expect(byTestId('new-task-recent')).toHaveLength(0);
    const hidden = byTestId('new-task-recent-hidden')[0];
    expect(StyleSheet.flatten(hidden.props.style)).toEqual(
      expect.objectContaining({ height: 0, overflow: 'hidden' }),
    );
    expect(hidden.props.pointerEvents).toBe('none');
    expect(hidden.props.accessibilityElementsHidden).toBe(true);
    expect(hidden.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(
      pressable('new-task-recent-recent-0').findByType(ActivityGlyph).props
        .active,
    ).toBe(false);
    expect(byTestId('new-task-recommendations')).toHaveLength(0);
    expect(byTestId('new-task-description')[0].props.value).toBe(
      '保留正在编辑的草稿',
    );

    await layout('new-task-welcome-viewport', 900);
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    const topInset =
      900 - tree!.root.findByType(TaskHomeContent).props.availableHeight;
    await layout('new-task-welcome-viewport', 430 + topInset);
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    expect(byTestId('new-task-recent-recent-2').length).toBeGreaterThan(0);
    expect(byTestId('new-task-recent-recent-3')).toHaveLength(0);
    await layout('new-task-welcome-viewport', 419 + topInset);
    expect(byTestId('new-task-recent')).toHaveLength(0);
    // Natural content measurements keep updating while hidden (font/width changes).
    await layout('new-task-welcome-viewport', 900);
    await layout('new-task-recent-recent-0', 300);
    expect(byTestId('new-task-recent')).toHaveLength(0);
    await layout('new-task-recent-recent-0', 58);
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    await layout('new-task-brand-content', 700);
    expect(byTestId('new-task-recent')).toHaveLength(0);
    await layout('new-task-brand-content', 130);
    expect(byTestId('new-task-recent').length).toBeGreaterThan(0);
    expect(calls.some(call => call.method === 'session/new')).toBe(false);
  });

  it('推荐卡片填入草稿并自动聚焦、展开输入区，不自动发送', async () => {
    install();
    const handlers = await render();
    expect(byTestId('new-task-recommendations').length).toBeGreaterThan(0);
    const focus = jest.spyOn(
      tree!.root.findByType(TextInput).instance,
      'focus',
    );
    const card = tree!.root.findAll(
      node =>
        typeof node.props.testID === 'string' &&
        node.props.testID.startsWith('new-task-recommendation-') &&
        typeof node.props.onPress === 'function',
    )[0];
    await ReactTestRenderer.act(async () => card.props.onPress());
    expect(handlers.onDraftChange).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(
      tree!.root.findAllByProps({ placeholder: DESCRIPTION_PLACEHOLDER })
        .length,
    ).toBeGreaterThan(0);
    expect(byTestId('new-task-recommendations')).toHaveLength(0);
    expect(calls.some(call => call.method === 'session/new')).toBe(false);
  });

  it('从对话页返回时显示带任务名的胶囊，点它进原会话（T13）', async () => {
    install();
    const handlers = await render({
      resumeTask: { sessionId: 'task-7', cwd: '/repo', title: '整理周报' },
    });
    const pill = pressable('new-task-resume');
    expect(pill.props.accessibilityLabel).toBe('回到「整理周报」');
    await ReactTestRenderer.act(async () => pill.props.onPress());
    expect(handlers.onOpenSession).toHaveBeenCalledWith(
      'task-7',
      '/repo',
      '整理周报',
    );
    // 胶囊只是入口，不该顺手建会话
    expect(calls.some(call => call.method === 'session/new')).toBe(false);
  });

  it('没有 resumeTask 时不渲染胶囊', async () => {
    install();
    await render();
    expect(byTestId('new-task-resume')).toHaveLength(0);
  });

  it('主标题在页面重挂载后保持相同', async () => {
    install();
    await render();
    const headline = tree!.root.findByProps({ testID: 'new-task-headline' })
      .props.children;
    const subtitle = tree!.root.findByProps({ testID: 'new-task-subtitle' })
      .props.children;
    await ReactTestRenderer.act(async () => tree!.unmount());
    tree = null;
    await render();
    expect(
      tree!.root.findByProps({ testID: 'new-task-headline' }).props.children,
    ).toBe(headline);
    expect(
      tree!.root.findByProps({ testID: 'new-task-subtitle' }).props.children,
    ).toBe(subtitle);
  });
  it('跨时段及回到前台时更新问候语，同一时段保持稳定', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 10, 6, 10, 59, 30));
    const listener = jest.spyOn(AppState, 'addEventListener');
    try {
      await ReactTestRenderer.act(async () => {
        tree = ReactTestRenderer.create(
          <TaskHomeContent
            machineId={MACHINE}
            sessions={[]}
            expanded={false}
            hasDraft={false}
            disabled={false}
            onChoosePrompt={jest.fn()}
            onOpenSession={jest.fn()}
          />,
        );
      });
      const headline = () =>
        tree!.root.findByProps({ testID: 'new-task-headline' }).props.children;
      const subtitle = () =>
        tree!.root.findByProps({ testID: 'new-task-subtitle' }).props.children;
      const morning = headline();
      const morningSubtitle = subtitle();
      expect(morningSubtitle).toBe(getHomeGreeting().subtitle);
      expect(morning).toBe(getHomeHeadline());
      await ReactTestRenderer.act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(headline()).toBe(getHomeHeadline());
      expect(headline()).not.toBe(morning);
      const noon = headline();
      const noonSubtitle = subtitle();
      expect(noonSubtitle).toBe(getHomeGreeting().subtitle);
      expect(noonSubtitle).not.toBe(morningSubtitle);
      await ReactTestRenderer.act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(headline()).toBe(noon);
      expect(subtitle()).toBe(noonSubtitle);
      await ReactTestRenderer.act(async () => {
        jest.setSystemTime(new Date(2026, 10, 6, 18));
        for (const [event, onStateChange] of listener.mock.calls) {
          if (event === 'change') onStateChange('active');
        }
      });
      expect(headline()).toBe(getHomeHeadline());
      expect(headline()).not.toBe(noon);
      expect(subtitle()).toBe(getHomeGreeting().subtitle);
      expect(subtitle()).not.toBe(noonSubtitle);
    } finally {
      ReactTestRenderer.act(() => tree?.unmount());
      tree = null;
      jest.useRealTimers();
    }
  });
  it('输入区复用底部模糊，随实际高度更新且背景采样不包含输入控件', async () => {
    install();
    await render();
    const bottom = () =>
      tree!.root
        .findAllByType(HeaderBackdrop)
        .find(node => node.props.edge === 'bottom')!;
    expect(bottom().props.BottomFrame).toBe(ComposerBackdropFrame);
    const source = tree!.root.findByProps({
      nativeID: bottom().props.sourceNativeID,
    });
    expect(source.findAllByType(TextInput)).toHaveLength(0);
    const frame = byTestId('new-task-composer-frame').find(
      node => typeof node.props.onLayout === 'function',
    )!;
    await ReactTestRenderer.act(async () =>
      frame.props.onLayout({ nativeEvent: { layout: { height: 200 } } }),
    );
    const expanded = bottom().props.navHeight;
    await ReactTestRenderer.act(async () =>
      frame.props.onLayout({ nativeEvent: { layout: { height: 120 } } }),
    );
    expect(expanded - bottom().props.navHeight).toBe(80);
    expect(bottom().props.fadeTopOffset).toBe(-bottom().props.fadeHeight);
  });
  it('首页采用固定紧凑标题，保留返回与设备入口', async () => {
    const handlers = await render();
    const nav = tree!.root.findByType(ScreenNav);
    expect(nav.props.title).toBe(appName());
    expect(tree!.root.findAllByType(ScreenTitle)).toHaveLength(0);
    nav.props.onBack();
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });
  it('显示标题、设备名和描述占位，不展示底部权限提示', async () => {
    install();
    await render();

    expect(texts()).toEqual(
      expect.arrayContaining([
        appName(),
        getHomeHeadline(),
        getHomeGreeting().subtitle,
      ]),
    );
    expect(texts().some(text => text.includes('权限模式：'))).toBe(false);

    const placeholder = byTestId('new-task-description').some(
      node => node.props.placeholder === '描述你想做的事…',
    );
    expect(placeholder).toBe(true);
  });

  it('进页面就用设备侧的默认模型预填，不显示「选择模型」（T19）', async () => {
    install();
    await render();
    // 设备目录里 default_model_id 是 m-1，新建页读过一次后应当直接显示它
    await flush();
    expect(
      pressable('model-picker-trigger').props.accessibilityLabel,
    ).toContain('Claude Sonnet 4.5');
    expect(texts()).not.toContain('选择模型');
    const input = tree!.root.find(
      node =>
        node.props.testID === 'new-task-description' &&
        typeof node.type === 'string',
    );
    await ReactTestRenderer.act(async () =>
      input.props.onFocus({ nativeEvent: {} }),
    );
    // 展开后仍然显示同一个默认模型，不会退回「选择模型」
    expect(texts()).not.toContain('选择模型');
    expect(
      tree!.root.findAllByProps({ placeholder: DESCRIPTION_PLACEHOLDER })
        .length,
    ).toBeGreaterThan(0);
  });

  it('输入框未激活时也显示统一入口，不显示撤销', async () => {
    install();
    await render();

    expect(byTestId('new-task-pick-project')).toHaveLength(0);
    expect(byTestId('new-task-pick-directory').length).toBeGreaterThan(0);
    expect(byTestId('new-task-clear-pick')).toHaveLength(0);
  });

  it('统一入口显示项目名，撤销可点', async () => {
    install();
    const handlers = await render({ project: PROJECT });

    expect(byTestId('new-task-pick-directory').length).toBeGreaterThan(0);
    expect(texts()).toEqual(expect.arrayContaining(['monkeyai-app']));

    await ReactTestRenderer.act(async () => {
      pressable('new-task-clear-pick').props.onPress();
    });
    expect(handlers.onClearPick).toHaveBeenCalledTimes(1);
  });

  it('选了工作目录后入口只显示目录名', async () => {
    install();
    await render({ directory: DIRECTORY });

    expect(byTestId('new-task-pick-project')).toHaveLength(0);
    expect(byTestId('new-task-pick-directory').length).toBeGreaterThan(0);
    expect(texts()).toContain('inno');
    expect(texts()).not.toContain(DIRECTORY);
  });

  it('统一入口打开目录选择器', async () => {
    install();
    const handlers = await render();

    await ReactTestRenderer.act(async () => {
      pressable('new-task-pick-directory').props.onPress();
    });
    expect(handlers.onPickDirectory).toHaveBeenCalledTimes(1);
  });
});

describe('NewTaskScreen 提交', () => {
  it('描述为空时按钮禁用', async () => {
    install();
    await render();

    expect(disabled('new-task-submit')).toBe(true);
  });

  it('填了描述后按钮可用，提交把 cwd 带进 session/new', async () => {
    install();
    const handlers = await render({ project: PROJECT });

    const input = byTestId('new-task-description').find(
      node => typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input?.props.onChangeText('  修复登录报错  ');
    });
    expect(disabled('new-task-submit')).toBe(false);

    await ReactTestRenderer.act(async () => {
      pressable('new-task-submit').props.onPress();
    });
    await flush();

    const created = calls.find(call => call.method === 'session/new');
    expect(created?.params.cwd).toBe(PROJECT.cwd);
    expect(handlers.onCreated).toHaveBeenCalledWith('new-1', PROJECT.cwd);
  });

  it('描述作为首条消息经 session/prompt 发出，文本已去首尾空白', async () => {
    install();
    await render({ directory: DIRECTORY });

    const input = byTestId('new-task-description').find(
      node => typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input?.props.onChangeText('  跑一下 lint  ');
    });
    await ReactTestRenderer.act(async () => {
      pressable('new-task-submit').props.onPress();
    });
    await flush();

    const prompt = calls.find(call => call.method === 'session/prompt');
    expect(prompt?.params.sessionId).toBe('new-1');
    expect(prompt?.params.prompt).toEqual([
      { type: 'text', text: '跑一下 lint' },
    ]);
  });

  it('都没有选时 cwd 为空串，交给执行设备建默认工作区', async () => {
    install();
    await render();

    const input = byTestId('new-task-description').find(
      node => typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input?.props.onChangeText('看看仓库结构');
    });
    await ReactTestRenderer.act(async () => {
      pressable('new-task-submit').props.onPress();
    });
    await flush();

    const created = calls.find(call => call.method === 'session/new');
    expect(created?.params.cwd).toBe('');
  });

  it('创建失败时提示并恢复按钮', async () => {
    install(true);
    await render({ project: PROJECT });

    const input = byTestId('new-task-description').find(
      node => typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input?.props.onChangeText('会失败的创建');
    });
    await ReactTestRenderer.act(async () => {
      pressable('new-task-submit').props.onPress();
    });
    await flush();

    expect(showToast).toHaveBeenCalledWith('新建任务失败，请重试');
    expect(disabled('new-task-submit')).toBe(false);
    expect(calls.some(call => call.method === 'session/prompt')).toBe(false);
  });
});

describe('NewTaskScreen 未接入的能力', () => {
  it('不展示本期未实现的能力按钮', async () => {
    install();
    await render();

    for (const label of ['专家', '技能', '规则', '更多']) {
      expect(
        tree!.root.findAllByProps({ testID: `new-task-chip-${label}` }),
      ).toHaveLength(0);
      expect(texts()).not.toContain(label);
    }
  });

  it('选择区域和输入卡片使用列表卡片背景且无边框，附件上方无分隔线', async () => {
    install();
    await render();
    const theme = makeTheme('dark');
    for (const id of ['new-task-pick-directory']) {
      const style = StyleSheet.flatten(pressable(id).props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(36);
      expect(style.borderWidth ?? 0).toBe(0);
    }
    const composer = tree!.root.findAll(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.backgroundColor ===
          theme.color.card &&
        node.findAllByProps({ testID: 'new-task-model' }).length > 0,
    )[0];
    const style = StyleSheet.flatten(composer.props.style);
    expect(style.backgroundColor).toBe(theme.color.card);
    expect(style.borderWidth ?? 0).toBe(0);
    const modelStyle = StyleSheet.flatten(
      tree!.root.findByProps({ testID: 'new-task-model' }).props.style,
    );
    expect(modelStyle.maxWidth).toBeTruthy();
    expect(modelStyle.borderWidth ?? 0).toBe(0);
    const row = tree!.root.findByProps({ testID: 'new-task-model' }).parent!;
    expect(StyleSheet.flatten(row.props.style).borderTopWidth ?? 0).toBe(0);
  });

  it('附件按钮在没有原生选择器时提示平台不支持', async () => {
    install();
    await render();

    await ReactTestRenderer.act(async () => {
      pressable('new-task-attach').props.onPress();
    });
    const request = sheetRequest();
    if (request?.kind !== 'attachment-source') throw new Error('未打开附件面板');
    closeSheet();
    request.onChoose('file');
    // jest 里 Platform.OS 是 ios，原生模块不存在：应当明确说平台不支持，
    // 而不是弹一个「待接入」把功能缺失伪装成未完成
    expect(showToast).toHaveBeenCalledWith('当前平台还不支持附件上传');
  });

  it('返回按钮回调 onBack', async () => {
    install();
    const handlers = await render();

    await ReactTestRenderer.act(async () => {
      pressable('new-task-back').props.onPress();
    });
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });
});

test('主界面入口打开任务抽屉和设备选择；离线时可保留草稿但不能提交', async () => {
  const onOpenTasks = jest.fn();
  const onPressDevice = jest.fn();
  await render({
    onOpenTasks,
    onPressDevice,
    unavailableHint: '设备已离线',
    draft: '待发送草稿',
  });
  await ReactTestRenderer.act(async () => {
    pressable('tasks-drawer-open').props.onPress();
  });
  expect(onOpenTasks).toHaveBeenCalledTimes(1);
  await ReactTestRenderer.act(async () => {
    pressable('new-task-device').props.onPress();
  });
  expect(onPressDevice).toHaveBeenCalledTimes(1);
  expect(disabled('new-task-submit')).toBe(true);
  expect(byTestId('new-task-description')[0].props.value).toBe('待发送草稿');
  await ReactTestRenderer.act(async () => {
    pressable('new-task-submit').props.onPress();
  });
  await flush();
  expect(calls.some(call => call.method === 'session/new')).toBe(false);
});

describe('新对话中间区域的边界回弹', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  /** 带 bounces 的那一层才是真正的 ScrollView。 */
  function welcomeScroll(): ReactTestRenderer.ReactTestInstance {
    const node = byTestId('new-task-welcome-scroll').find(
      item => typeof item.props.bounces === 'boolean',
    );
    if (!node) throw new Error('找不到中间区域的 ScrollView');
    return node;
  }

  it('鸿蒙关掉 overscroll：bounces 与 overScrollMode 都关', async () => {
    Platform.OS = 'harmony' as typeof Platform.OS;
    await render();

    expect(welcomeScroll().props.bounces).toBe(false);
    expect(welcomeScroll().props.overScrollMode).toBe('never');
  });

  it('其他平台保持系统默认回弹，不改 iOS 橡皮筋与 Android 光晕', async () => {
    Platform.OS = 'ios' as typeof Platform.OS;
    await render();

    expect(welcomeScroll().props.bounces).toBe(true);
    expect(welcomeScroll().props.overScrollMode).toBe('auto');
  });
});
