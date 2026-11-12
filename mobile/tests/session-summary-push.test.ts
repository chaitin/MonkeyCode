/**
 * [INPUT]: 依赖 store/sessions 的 useSessions 与假 ACP 客户端。
 * [OUTPUT]: 覆盖摘要通知被动更新列表、慢速兜底轮询与删除广播。
 * [POS]: 列表实时性的回归；被动通道失灵会让任务状态停在打开那一刻。
 * [PROTOCOL]: 通知形状见 runtime internal/session/summary.go 的 notifySummary。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import {
  SESSION_LIST_REFRESH_MS,
  resetSessionsForTests,
  setSessionRuntimeDeps,
  useSessions,
} from '../src/store/sessions';
import type { AcpClient, SessionService } from '../src/services';
import type { SessionSummary } from '../src/types';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const listSession = (overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: 's-1',
  title: '已有任务',
  cwd: '/work',
  status: 'idle',
  isDefaultWorkspace: true,
  updatedAt: '2026-11-05T08:00:00.000Z',
  ...overrides,
});

type NotificationHandler = (method: string, params: unknown) => void;

let handlers: Map<string, Set<NotificationHandler>>;
let listResult: SessionSummary[];
let client: AcpClient;
let service: SessionService;

function notify(method: string, params: unknown): void {
  for (const handler of [...(handlers.get(method) ?? [])]) {
    handler(method, params);
  }
}

beforeEach(() => {
  handlers = new Map();
  listResult = [];
  client = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready',
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' }),
    capabilities: () => ({}),
    request: jest.fn(async () => ({})) as unknown as AcpClient['request'],
    on: (method: string, handler: NotificationHandler) => {
      const set = handlers.get(method) ?? new Set();
      set.add(handler);
      handlers.set(method, set);
      return () => {
        set.delete(handler);
      };
    },
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
  service = {
    list: jest.fn(async () => listResult),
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
    createClient: () => client,
    createService: () => service,
    createWriter: () => new SessionWriter({ client }),
    createModels: () => new ModelService({ client }),
  });
  jest.useFakeTimers();
});

afterEach(() => {
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function mount(): Promise<{
  current(): ReturnType<typeof useSessions>;
  tree: ReactTestRenderer.ReactTestRenderer;
}> {
  let snapshot: ReturnType<typeof useSessions> | null = null;
  function Probe(): null {
    snapshot = useSessions(MACHINE);
    return null;
  }
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(React.createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
  });
  return { current: () => snapshot!, tree: tree! };
}

/** 卸载也要在 act 里：effect 的清理会写 store，否则 React 报警告。 */
async function unmount(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.unmount();
  });
}

describe('摘要通知被动更新列表', () => {
  it('状态变化直接落到列表，不为此重拉 session/list', async () => {
    listResult = [listSession()];
    const { current, tree } = await mount();
    expect(service.list).toHaveBeenCalledTimes(1);
    expect(current().sessions[0].status).toBe('idle');

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-1',
        state: { status: 'running', updatedAt: '2026-11-05T09:00:00.000Z' },
        finish: false,
      });
    });

    expect(current().sessions[0].status).toBe('running');
    expect(current().sessions[0].updatedAt).toBe('2026-11-05T09:00:00.000Z');
    // 被动通道承担主要刷新，不该因此多打一次全量请求
    expect(service.list).toHaveBeenCalledTimes(1);
    await unmount(tree);
  });

  it('别的端新建的任务带全量摘要时直接补进列表最前', async () => {
    listResult = [listSession()];
    const { current, tree } = await mount();

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-2',
        state: {
          cwd: '/other',
          title: null,
          status: 'created',
          updatedAt: '2026-11-05T08:30:00.000Z',
          isDefaultWorkspace: false,
        },
        finish: false,
      });
    });

    expect(current().sessions.map(item => item.sessionId)).toEqual([
      's-2',
      's-1',
    ]);
    expect(current().sessions[0].title).toBeNull();
    expect(service.list).toHaveBeenCalledTimes(1);
    await unmount(tree);
  });

  it('缺 cwd 的陌生会话不插入，等兜底轮询补齐', async () => {
    listResult = [listSession()];
    const { current, tree } = await mount();

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-unknown',
        state: { status: 'idle' },
        finish: false,
      });
    });

    expect(current().sessions).toHaveLength(1);
    await unmount(tree);
  });

  it('归档与已读字段能同步，值为空时退回未归档', async () => {
    listResult = [listSession()];
    const { current, tree } = await mount();

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-1',
        state: { archivedAt: '2026-11-05T09:00:00.000Z', readAt: null },
        finish: false,
      });
    });
    expect(current().sessions[0].archivedAt).toBe('2026-11-05T09:00:00.000Z');

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-1',
        state: { archivedAt: null, readAt: '2026-11-05T09:10:00.000Z' },
        finish: false,
      });
    });
    expect(current().sessions[0].archivedAt).toBeUndefined();
    expect(current().sessions[0].readAt).toBe('2026-11-05T09:10:00.000Z');
    await unmount(tree);
  });

  it('同样内容的通知不触发重渲染', async () => {
    listResult = [listSession()];
    const { current, tree } = await mount();
    const before = current().sessions;

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/state', {
        sessionId: 's-1',
        state: { status: 'idle', updatedAt: '2026-11-05T08:00:00.000Z' },
        finish: false,
      });
    });

    // 引用未变：合并时逐字段比对过，值一致就不换数组
    expect(current().sessions).toBe(before);
    await unmount(tree);
  });

  it('删除广播把任务移出列表', async () => {
    listResult = [listSession(), listSession({ sessionId: 's-2', title: '第二条' })];
    const { current, tree } = await mount();

    await ReactTestRenderer.act(async () => {
      notify('_monkeyai/session/deleted', { sessionId: 's-1' });
    });

    expect(current().sessions.map(item => item.sessionId)).toEqual(['s-2']);
    await unmount(tree);
  });

  it('兜底轮询是两分钟一次，期间不额外打请求', async () => {
    listResult = [listSession()];
    const { tree } = await mount();
    expect(service.list).toHaveBeenCalledTimes(1);

    // 旧的 15 秒节奏在这里没有额外的全量请求
    await ReactTestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(SESSION_LIST_REFRESH_MS - 1_000);
    });
    expect(service.list).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
    });
    expect(service.list).toHaveBeenCalledTimes(2);
    await unmount(tree);
  });
});
