/**
 * [INPUT]: 依赖 ReplyBanner、ScreenNav 的 hasUnread 圆点与 mock 的会话列表 / 未读集合。
 * [OUTPUT]: 覆盖 T22 的完成通知：新未读才弹、点击主体跳转、三向划出与层叠、正在看的会话不弹、
 *           同一条只弹一次，以及标题按钮上的未读红点。
 * [POS]: 气泡与红点的回归；不发请求、不连设备。
 * [PROTOCOL]: 冷启动已有的未读只当基线；当前会话不提示；同一会话只提示一次。
 */

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import {
  PanResponder,
  Text,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from 'react-native';
import { Icon } from '../src/ui/Icon';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

/** 用例之间共享的可变桩：改这里的值再 update 组件。名字以 mock 开头才允许在工厂里引用。 */
const mockSessions: { list: any[] } = { list: [] };
let mockUnread = new Set<string>();

jest.mock('../src/store/sessions', () => ({
  useSessions: () => ({
    sessions: mockSessions.list,
    loading: false,
    offline: false,
    phase: 'ready',
    error: null,
    refresh: async () => undefined,
  }),
}));
jest.mock('../src/store/task-reads', () => ({
  useUnreadTasks: () => mockUnread,
}));

import { ReplyBanner, REPLY_BANNER_MS } from '../src/components/ReplyBanner';
import { ScreenNav } from '../src/components/ScreenHeader';
import { SettingsScope } from '../src/ui/settings/controls';

function session(sessionId: string, title?: string) {
  return {
    sessionId,
    title: title ?? null,
    cwd: '/repo',
    status: 'idle' as const,
    updatedAt: '2026-11-06T02:00:00Z',
    isDefaultWorkspace: false,
  };
}

const mounted: Renderer.ReactTestRenderer[] = [];
afterEach(() => {
  act(() => mounted.splice(0).forEach(tree => tree.unmount()));
  jest.useRealTimers();
  jest.restoreAllMocks();
});

beforeEach(() => {
  mockSessions.list = [];
  mockUnread = new Set<string>();
});

async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++)
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
}

function mountBanner(onOpen = jest.fn(), activeSessionId?: string) {
  let tree!: Renderer.ReactTestRenderer;
  const render = () => (
    <SettingsScope>
      <ReplyBanner
        machineId="mac"
        activeSessionId={activeSessionId}
        onOpen={onOpen}
      />
    </SettingsScope>
  );
  act(() => {
    tree = Renderer.create(render());
    mounted.push(tree);
  });
  const rerender = async () => {
    await act(async () => tree.update(render()));
    await flush();
  };
  return { tree, onOpen, rerender };
}

describe('T22 新回复气泡', () => {
  it('第一次拿到列表时的未读只当基线，不补弹', async () => {
    mockSessions.list = [session('task-a', '整理周报')];
    mockUnread = new Set(['task-a']);
    const { tree } = mountBanner();
    await flush();
    expect(
      tree.root.findAll(node => node.props.testID === 'reply-banner'),
    ).toHaveLength(0);
  });

  it('新增未读显示已完成与任务名，无查看按钮，点击主体打开会话', async () => {
    mockSessions.list = [session('task-a', '整理周报')];
    mockUnread = new Set(['task-a']);
    const { tree, onOpen, rerender } = mountBanner();
    await flush();

    mockSessions.list = [
      session('task-a', '整理周报'),
      session('task-b', '写预算'),
    ];
    mockUnread = new Set(['task-a', 'task-b']);
    await rerender();

    expect(
      tree.root.findAll(node => node.props.testID === 'reply-banner').length,
    ).toBeGreaterThan(0);

    const labels = tree.root
      .findAllByType(Text)
      .map(node => node.props.children);
    expect(labels).toContain('已完成 · 写预算');
    expect(labels).not.toContain('查看');
    expect(
      tree.root.findAllByType(Icon).find(node => node.props.name === 'close')
        ?.props.size,
    ).toBe(16.5);

    const open = tree.root.findAll(
      node =>
        node.props.testID === 'reply-banner-open' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => open.props.onPress());
    expect(onOpen).toHaveBeenCalledWith('task-b', '/repo', '写预算');
    expect(
      tree.root.findAll(node => node.props.testID === 'reply-banner'),
    ).toHaveLength(0);
  });

  it('当前正在看的会话即使新回复也不弹', async () => {
    mockSessions.list = [session('task-a', '整理周报')];
    mockUnread = new Set(['task-a']);
    const { tree, rerender } = mountBanner(jest.fn(), 'task-b');
    await flush();

    mockSessions.list = [
      session('task-a', '整理周报'),
      session('task-b', '写预算'),
    ];
    mockUnread = new Set(['task-a', 'task-b']);
    await rerender();

    // task-b 是当前会话；task-a 在基线里，所以一个都不该弹
    expect(
      tree.root.findAll(node => node.props.testID === 'reply-banner'),
    ).toHaveLength(0);
  });

  it('同一条只弹一次：关掉之后不会被同一条又顶起来', async () => {
    mockSessions.list = [session('task-a', '整理周报')];
    mockUnread = new Set(['task-a']);
    const { tree, rerender } = mountBanner();
    await flush();

    mockSessions.list = [
      session('task-a', '整理周报'),
      session('task-b', '写预算'),
    ];
    mockUnread = new Set(['task-a', 'task-b']);
    await rerender();

    const close = tree.root.findAll(
      node =>
        node.props.testID === 'reply-banner-close' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => close.props.onPress());
    await rerender();
    expect(
      tree.root.findAll(node => node.props.testID === 'reply-banner'),
    ).toHaveLength(0);
  });

  it('同批多条通知层叠，关闭前层后露出下一条，额外通知排队', async () => {
    mockSessions.list = [session('base')];
    const { tree, rerender } = mountBanner();
    mockSessions.list = [
      session('base'),
      ...['b', 'c', 'd', 'e'].map(id => session(id)),
    ];
    mockUnread = new Set(['b', 'c', 'd', 'e']);
    await rerender();
    const card = (id: string) =>
      tree.root.findAllByProps({ testID: `reply-banner-card-${id}` });
    expect(card('b')[0].props.pointerEvents).toBe('auto');
    expect(card('c')[0].props.pointerEvents).toBe('none');
    expect(card('d').length).toBeGreaterThan(0);
    expect(card('e')).toHaveLength(0);
    const close = card('b')[0].find(
      node =>
        node.props.testID === 'reply-banner-close' &&
        typeof node.props.onPress === 'function',
    );
    await act(async () => close.props.onPress());
    expect(card('b')).toHaveLength(0);
    expect(card('c')[0].props.pointerEvents).toBe('auto');
    expect(card('e').length).toBeGreaterThan(0);
    await rerender();
    expect(card('b')).toHaveLength(0);
    expect(mockUnread.has('b')).toBe(true);
  });

  it.each([
    { dx: -90, dy: 0, vx: 0, vy: 0, dismissed: true, label: '左划' },
    { dx: 90, dy: 0, vx: 0, vy: 0, dismissed: true, label: '右划' },
    { dx: 0, dy: -60, vx: 0, vy: 0, dismissed: true, label: '上划' },
    { dx: -12, dy: 0, vx: -0.9, vy: 0, dismissed: true, label: '快速左甩' },
    { dx: 0, dy: -12, vx: 0, vy: -0.9, dismissed: true, label: '快速上甩' },
    { dx: 12, dy: -10, vx: 0, vy: 0, dismissed: false, label: '短距离回弹' },
    { dx: 0, dy: 80, vx: 0, vy: 1, dismissed: false, label: '下划不关闭' },
  ])(
    '$label 只操作当前提示，不打开任务',
    async ({ dx, dy, vx, vy, dismissed }) => {
      const spy = jest.spyOn(PanResponder, 'create');
      mockSessions.list = [session('base')];
      const { tree, rerender, onOpen } = mountBanner();
      mockSessions.list = [session('base'), session('new')];
      mockUnread = new Set(['new']);
      await rerender();
      const handlers = spy.mock.calls.at(-1)![0];
      const event = {} as GestureResponderEvent;
      const gesture = { dx, dy, vx, vy } as PanResponderGestureState;
      expect(handlers.onMoveShouldSetPanResponder?.(event, gesture)).toBe(
        Math.abs(dx) > 8 || dy < -8,
      );
      act(() => {
        handlers.onPanResponderGrant?.(event, gesture);
        handlers.onPanResponderMove?.(event, gesture);
        handlers.onPanResponderRelease?.(event, gesture);
      });
      expect(
        tree.root.findAllByProps({ testID: 'reply-banner' }).length === 0,
      ).toBe(dismissed);
      expect(onOpen).not.toHaveBeenCalled();
      await rerender();
      expect(
        tree.root.findAllByProps({ testID: 'reply-banner' }).length === 0,
      ).toBe(dismissed);
    },
  );

  it('新增通知不重置前一条的计时，超时只移除对应提示', async () => {
    const spy = jest.spyOn(global, 'setTimeout');
    mockSessions.list = [session('base')];
    const { tree, rerender } = mountBanner();
    mockSessions.list = [session('base'), session('first')];
    mockUnread = new Set(['first']);
    await rerender();
    const firstTimer = spy.mock.calls.filter(
      call => call[1] === REPLY_BANNER_MS,
    );
    expect(firstTimer).toHaveLength(1);
    mockSessions.list = [session('base'), session('second'), session('first')];
    mockUnread = new Set(['first', 'second']);
    await rerender();
    expect(
      spy.mock.calls.filter(call => call[1] === REPLY_BANNER_MS),
    ).toHaveLength(2);
    act(() => (firstTimer[0][0] as () => void)());
    expect(
      tree.root.findAllByProps({ testID: 'reply-banner-card-first' }),
    ).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'reply-banner-card-second' }).length,
    ).toBeGreaterThan(0);
  });
});

describe('T22 标题左侧小红点', () => {
  it('hasUnread 单独渲染一颗绿色圆点，并写进无障碍文案', () => {
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <ScreenNav
            onBack={() => undefined}
            leadingIcon="list"
            leadingBadge={0}
            hasUnread
            backLabel="打开任务列表"
            title="整理周报"
          />
        </SettingsScope>,
      );
    });
    expect(
      tree.root.findAll(node => node.props.testID === 'sidebar-unread-badge')
        .length,
    ).toBeGreaterThan(0);
    // 没有待确认时不该出现黄色角标
    expect(
      tree.root.findAll(
        node => node.props.testID === 'sidebar-attention-badge',
      ),
    ).toHaveLength(0);
    expect(
      tree.root.findAll(
        node =>
          node.props.accessibilityLabel === '打开任务列表，有任务收到新回复',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('两种角标同一位置，待确认压过未读：只出红点，不出绿点', () => {
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <ScreenNav
            onBack={() => undefined}
            leadingIcon="list"
            leadingBadge={2}
            hasUnread
            backLabel="打开任务列表"
            title="整理周报"
          />
        </SettingsScope>,
      );
    });
    // 位置统一在右上角，两者叠在一起没有意义：待确认更急，优先显示
    expect(
      tree.root.findAll(node => node.props.testID === 'sidebar-attention-badge')
        .length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAll(node => node.props.testID === 'sidebar-unread-badge'),
    ).toHaveLength(0);
    expect(
      tree.root.findAll(
        node =>
          node.props.accessibilityLabel ===
          '打开任务列表，2 个任务待确认，有任务收到新回复',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('没有未读时不渲染圆点', () => {
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <ScreenNav
            onBack={() => undefined}
            leadingIcon="list"
            title="整理周报"
          />
        </SettingsScope>,
      );
    });
    expect(
      tree.root.findAll(node => node.props.testID === 'sidebar-unread-badge'),
    ).toHaveLength(0);
  });
});
