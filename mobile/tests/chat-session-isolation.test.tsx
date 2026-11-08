/**
 * [INPUT]: 依赖 store/chat 的 useChat、store/sessions 的运行时注入点与假 ACP 客户端。
 * [OUTPUT]: 覆盖「在途状态按会话隔离」与「审批应答闭环（respond + answer）」。
 * [POS]: 多任务并行时的回归；一个任务在跑不该挡住另一个任务发消息。
 * [PROTOCOL]: 服务端请求必须应答，见 docs/IMPLEMENTATION-NOTES §4.8。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import { useChat, resetChatForTests } from '../src/store/chat';
import { resetSessionsForTests, setSessionRuntimeDeps } from '../src/store/sessions';
import type { SessionRuntimeDeps } from '../src/store/sessions';
import type { AcpClient, SessionService } from '../src/services';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const MACHINE = 'machine-1';
const SESSION_A = 'session-a';
const SESSION_B = 'session-b';

interface Deferred {
  promise: Promise<unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

function deferred(): Deferred {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Harness {
  client: AcpClient;
  service: SessionService;
  /** 每条 session/prompt 的挂起句柄，按调用顺序 */
  prompts: Deferred[];
  requests: { method: string; params: unknown }[];
  /** 触发一次服务端请求 */
  emitRequest(method: string, params: unknown, rpcId: number | string): void;
  /** 派发一条服务端通知（例如 _monkeyai/session/request_cancelled） */
  emitNotification(method: string, params: unknown): void;
  /** 收到的 JSON-RPC 应答（respond / cancelServerRequest） */
  responded: { rpcId: number | string; result: unknown }[];
}

function createHarness(): Harness {
  let serverHandler:
    | ((method: string, params: unknown, rpcId: number | string) => void)
    | null = null;
  const prompts: Deferred[] = [];
  const requests: { method: string; params: unknown }[] = [];
  const responded: { rpcId: number | string; result: unknown }[] = [];
  const listeners = new Map<string, Set<(m: string, p: unknown) => void>>();
  /** 派发一条服务端通知；没有订阅者时什么都不做。 */
  const emitNotification = (method: string, params: unknown) => {
    for (const handler of listeners.get(method) ?? []) handler(method, params);
  };

  const client = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready' as const,
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' as const }),
    capabilities: () => ({}),
    request: jest.fn(async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === 'session/prompt') {
        const slot = deferred();
        prompts.push(slot);
        return slot.promise;
      }
      return {};
    }) as unknown as AcpClient['request'],
    on: (method: string, handler: (m: string, p: unknown) => void) => {
      const set = listeners.get(method) ?? new Set();
      set.add(handler);
      listeners.set(method, set);
      return () => set.delete(handler);
    },
    onServerRequest: (handler: typeof serverHandler) => {
      serverHandler = handler;
      return () => {
        serverHandler = null;
      };
    },
    respond: (rpcId: number | string, result: unknown) => {
      responded.push({ rpcId, result });
    },
    cancelServerRequest: (rpcId: number | string) => {
      responded.push({ rpcId, result: { outcome: { outcome: 'cancelled' } } });
    },
  } as unknown as AcpClient;

  const service: SessionService = {
    list: jest.fn(async () => []),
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

  return {
    client,
    service,
    prompts,
    requests,
    responded,
    emitRequest: (method, params, rpcId) => serverHandler?.(method, params, rpcId),
    emitNotification,
  };
}

let latest: ReturnType<typeof useChat> | null = null;

function Probe({ sessionId }: { sessionId: string }): React.JSX.Element {
  latest = useChat(MACHINE, sessionId);
  return <></>;
}

function tree(): ReactTestRenderer.ReactTestRenderer {
  return current!;
}

let current: ReactTestRenderer.ReactTestRenderer | null = null;
let harness: Harness;

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

async function mount(sessionId: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    current = ReactTestRenderer.create(<Probe sessionId={sessionId} />);
    await flush();
  });
}

async function switchTo(sessionId: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree().update(<Probe sessionId={sessionId} />);
    await flush();
  });
}

beforeEach(() => {
  harness = createHarness();
  const deps: SessionRuntimeDeps = {
    createClient: () => harness.client,
    createService: () => harness.service,
    createWriter: () => new SessionWriter({ client: harness.client }),
    createModels: () => new ModelService({ client: harness.client }),
  };
  setSessionRuntimeDeps(deps);
  resetChatForTests();
  latest = null;
});

afterEach(() => {
  if (current) {
    ReactTestRenderer.act(() => current?.unmount());
    current = null;
  }
  resetChatForTests();
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
  latest = null;
});

describe('在途状态按会话隔离', () => {
  it('A 在发送中，切到 B 仍然可以发消息', async () => {
    await mount(SESSION_A);

    // A 发一条：prompt 一直挂着，A 的 sending 为 true
    await ReactTestRenderer.act(async () => {
      latest!.send('A 的第一条').catch(() => undefined);
      await flush();
    });
    expect(latest!.sending).toBe(true);
    expect(harness.prompts).toHaveLength(1);

    await switchTo(SESSION_B);
    // 关键：B 不该继承 A 的「正在发送」
    expect(latest!.sending).toBe(false);

    await ReactTestRenderer.act(async () => {
      latest!.send('B 的请求').catch(() => undefined);
      await flush();
    });
    // 第二条 prompt 说明 B 真的发出去了，而不是被 A 挡住
    expect(harness.prompts).toHaveLength(2);

    const promptBodies = harness.requests
      .filter(item => item.method === 'session/prompt')
      .map(item => (item.params as { sessionId: string }).sessionId);
    expect(promptBodies).toEqual([SESSION_A, SESSION_B]);
  });

  it('切回 A 时它的发送状态还在', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      latest!.send('慢请求').catch(() => undefined);
      await flush();
    });
    expect(latest!.sending).toBe(true);

    await switchTo(SESSION_B);
    expect(latest!.sending).toBe(false);

    await switchTo(SESSION_A);
    expect(latest!.sending).toBe(true);
  });

  it('A 跑完不会把 B 的发送状态改掉', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      latest!.send('A 的').catch(() => undefined);
      await flush();
    });

    await switchTo(SESSION_B);
    await ReactTestRenderer.act(async () => {
      latest!.send('B 的').catch(() => undefined);
      await flush();
    });
    expect(latest!.sending).toBe(true);

    // 只结束 A 那一轮
    await ReactTestRenderer.act(async () => {
      harness.prompts[0].resolve({ stopReason: 'end_turn' });
      await flush();
    });
    expect(latest!.sending).toBe(true);

    // 再结束 B 才对 B 生效
    await ReactTestRenderer.act(async () => {
      harness.prompts[1].resolve({ stopReason: 'end_turn' });
      await flush();
    });
    expect(latest!.sending).toBe(false);
  });
});

describe('审批按会话保留', () => {
  const permissionParams = {
    sessionId: SESSION_A,
    toolCall: { toolCallId: 'tc-1', title: '写入 config.json' },
    options: [
      { optionId: 'allow', name: '允许', kind: 'allow_once' },
      { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
    ],
    _meta: { requestId: 'req-1', interactionVersion: 'v-1' },
  };

  it('在 B 页面时收到 A 的审批不丢，切回 A 能答', async () => {
    await mount(SESSION_B);
    await switchTo(SESSION_A);

    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 11);
      await flush();
    });
    expect(latest!.pendingInteraction?.kind).toBe('permission');

    // 切到 B：A 的审批不该跟着跑到 B 的页面上
    await switchTo(SESSION_B);
    expect(latest!.pendingInteraction).toBeNull();

    // 切回 A：还在这儿，可以继续答
    await switchTo(SESSION_A);
    expect(latest!.pendingInteraction?.kind).toBe('permission');

    await ReactTestRenderer.act(async () => {
      await latest!.answerPermission('allow');
      await flush();
    });
    expect(latest!.pendingInteraction).toBeNull();
  });

  /*
    别的端把这条请求答了（或切到免审批模式让引擎撤回）：运行时只把这个
    通知发给观察者，不处理它卡片就会一直留在界面上，点下去只会拿到
    already_resolved。
  */
  it('请求在别处结束后收掉卡片', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 31);
      await flush();
    });
    expect(latest!.pendingInteraction?.kind).toBe('permission');

    await ReactTestRenderer.act(async () => {
      harness.emitNotification('_monkeyai/session/request_cancelled', {
        sessionId: SESSION_A,
        requestId: 'req-1',
        interactionVersion: 'v-1',
        reason: 'answered_elsewhere',
      });
      await flush();
    });
    expect(latest!.pendingInteraction).toBeNull();
  });

  it('版本不同的撤销通知不误伤当前的卡片', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 41);
      await flush();
    });

    await ReactTestRenderer.act(async () => {
      harness.emitNotification('_monkeyai/session/request_cancelled', {
        sessionId: SESSION_A,
        requestId: 'req-1',
        interactionVersion: 'v-old',
        reason: 'answered_elsewhere',
      });
      await flush();
    });
    expect(latest!.pendingInteraction?.kind).toBe('permission');
  });

  it('别的会话的撤销通知不影响当前会话', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 51);
      await flush();
    });

    await ReactTestRenderer.act(async () => {
      harness.emitNotification('_monkeyai/session/request_cancelled', {
        sessionId: SESSION_B,
        requestId: 'req-1',
        interactionVersion: 'v-1',
        reason: 'answered_elsewhere',
      });
      await flush();
    });
    expect(latest!.pendingInteraction?.kind).toBe('permission');
  });

  it('回答审批时先关掉原 JSON-RPC 请求，再提交答案', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 21);
      await flush();
    });

    await ReactTestRenderer.act(async () => {
      await latest!.answerPermission('allow');
      await flush();
    });

    // 原请求必须应答，否则服务端那一轮永远等下去
    expect(harness.responded).toContainEqual({
      rpcId: 21,
      result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    });
    // 同时走 answer 方法落库
    const answer = harness.requests.find(
      item => item.method === '_monkeyai/session/interaction/answer',
    );
    expect(answer).toBeTruthy();
    expect((answer!.params as { response: unknown }).response).toEqual({
      outcome: 'selected',
      optionId: 'allow',
    });
  });

  it('问题按会话保留，回答时带 answers', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest(
        '_monkeyai/session/question',
        {
          sessionId: SESSION_A,
          questions: [
            {
              header: '范围',
              question: '要改哪些文件？',
              options: [{ label: '全部' }, { label: '仅当前' }],
              multiSelect: false,
            },
          ],
          _meta: { requestId: 'q-1', interactionVersion: 'v-2' },
        },
        31,
      );
      await flush();
    });
    expect(latest!.pendingInteraction?.kind).toBe('question');

    await switchTo(SESSION_B);
    expect(latest!.pendingInteraction).toBeNull();
    await switchTo(SESSION_A);
    expect(latest!.pendingInteraction?.kind).toBe('question');

    await ReactTestRenderer.act(async () => {
      await latest!.answerQuestion([
        { header: '范围', question: '要改哪些文件？', selected: ['全部'] },
      ]);
      await flush();
    });

    expect(harness.responded).toContainEqual({
      rpcId: 31,
      result: {
        outcome: { outcome: 'selected' },
        answers: [{ header: '范围', question: '要改哪些文件？', selected: ['全部'] }],
      },
    });
  });

  it('用户放弃处理也要关掉原请求，避免整轮挂死', async () => {
    await mount(SESSION_A);
    await ReactTestRenderer.act(async () => {
      harness.emitRequest('session/request_permission', permissionParams, 41);
      await flush();
    });

    await ReactTestRenderer.act(async () => {
      await latest!.dismissInteraction();
      await flush();
    });

    expect(latest!.pendingInteraction).toBeNull();
    expect(harness.responded).toContainEqual({
      rpcId: 41,
      result: { outcome: { outcome: 'cancelled' } },
    });
  });
});
