/**
 * [INPUT]: 依赖 src/acp/client、src/acp/transport 与自写的 FakeWebSocket。
 * [OUTPUT]: 覆盖 JSON-RPC 配对、超时、服务端请求应答、通知分发、握手校验与重连状态机。
 * [POS]: M4 回归测试；全部离线，不触网。
 * [PROTOCOL]: 行为依据 docs/IMPLEMENTATION-NOTES.md 4.2/4.7/4.8 的实测记录。
 */

import { createAcpClient, AcpClientErrorCode, AcpError } from '../src/acp/client';
import { REMOTE_REQUEST_TOO_LARGE } from '../src/acp/frame';
import { buildAcpUrl, TransportError, TransportErrorCode } from '../src/acp/transport';
import { REMOTE_ACP_FRAME_BYTES, RUNTIME_ACP_SUBPROTOCOL } from '../src/config';
import type { TicketView } from '../src/lib/contract';

/* ---------------- FakeWebSocket ---------------- */

type Listener = (event: unknown) => void;

class FakeWebSocket {
  static readonly instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocols: string[] | string | undefined;
  protocol = '';
  readonly sent: string[] = [];

  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(url: string, protocols?: string[] | string) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
  }

  static last(): FakeWebSocket {
    const instance = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!instance) throw new Error('no FakeWebSocket created yet');
    return instance;
  }

  static reset(): void {
    FakeWebSocket.instances.length = 0;
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.emit('close', { code: 1000, reason: '', wasClean: true });
  }

  /* ----- 测试驱动 ----- */

  /** 握手成功；selected 是服务端回选的子协议。 */
  open(selected: string = RUNTIME_ACP_SUBPROTOCOL): void {
    this.protocol = selected;
    this.emit('open', {});
  }

  receive(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }

  serverClose(code = 1006): void {
    this.emit('close', { code, reason: 'gone', wasClean: false });
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map(text => JSON.parse(text) as Record<string, unknown>);
  }

  lastFrame(): Record<string, unknown> {
    const frames = this.frames();
    const frame = frames[frames.length - 1];
    if (!frame) throw new Error('no frame sent');
    return frame;
  }

  clearSent(): void {
    this.sent.length = 0;
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/* ---------------- 夹具 ---------------- */

const MACHINE_ID = '82bd4951-1fee-4689-aed4-6e57de26567a';

function ticketOf(version = 1): TicketView {
  return {
    connectionId: 'd0483e1b-557e-4d2d-8d1d-8ad37141ea90',
    machineId: MACHINE_ID,
    httpBase: `http://115.159.57.250/api/v1/endpoints/${MACHINE_ID}/proxy/`,
    ticket: `ticket_v${version}_0123456789012345678901234567890123`,
    version,
    remainingMs: 899_000,
    scopes: ['session:read', 'session:control'],
  };
}

/** 推进一次宏任务 + 微任务队列，让 await 链继续。 */
async function flush(): Promise<void> {
  await jest.advanceTimersByTimeAsync(0);
}

/**
 * 立刻挂上拒绝处理，避免在假定时器推进期间产生 unhandled rejection 噪声。
 * 返回的 Promise 永不 reject，断言时再取错误。
 */
function capture<T>(promise: Promise<T>): Promise<T | Error> {
  return promise.then(
    value => value,
    (error: Error) => error,
  );
}

interface Harness {
  client: ReturnType<typeof createAcpClient>;
  ticketCalls: number;
  provider: jest.Mock<Promise<TicketView>, [string]>;
}

function makeHarness(provider?: jest.Mock<Promise<TicketView>, [string]>): Harness {
  const state: Harness = {
    client: undefined as unknown as ReturnType<typeof createAcpClient>,
    ticketCalls: 0,
    provider:
      provider ??
      jest.fn(async (_machineId: string) => {
        state.ticketCalls++;
        return ticketOf();
      }),
  };
  state.client = createAcpClient({
    ticketProvider: state.provider,
    reconnectBaseMs: 1_000,
    reconnectMaxMs: 30_000,
    maxFailures: 5,
    // 固定抖动系数，退避就是 1s / 2s / 4s / 8s / 16s
    random: () => 0.5,
  });
  return state;
}

/** 建立连接并应答 initialize。 */
async function connectReady(harness: Harness): Promise<FakeWebSocket> {
  const done = harness.client.connect(MACHINE_ID);
  await flush();
  const ws = FakeWebSocket.last();
  ws.open();
  await flush();
  const init = ws.lastFrame();
  expect(init.method).toBe('initialize');
  ws.receive({
    jsonrpc: '2.0',
    id: init.id,
    result: { protocolVersion: 1, agentCapabilities: { _meta: { terminal: { version: 1 } } } },
  });
  await flush();
  await done;
  return ws;
}

beforeEach(() => {
  jest.useFakeTimers();
  FakeWebSocket.reset();
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
});

afterEach(() => {
  jest.useRealTimers();
});

/* ---------------- buildAcpUrl ---------------- */

describe('buildAcpUrl', () => {
  const prefix = `http://115.159.57.250/api/v1/endpoints/${MACHINE_ID}/proxy/`;

  it('保留 http_base 的路径前缀', () => {
    expect(buildAcpUrl(prefix)).toBe(
      `ws://115.159.57.250/api/v1/endpoints/${MACHINE_ID}/proxy/acp`,
    );
  });

  it('https 换成 wss', () => {
    expect(buildAcpUrl('https://edge.example.com/api/v1/endpoints/x/proxy/')).toBe(
      'wss://edge.example.com/api/v1/endpoints/x/proxy/acp',
    );
  });

  it('末尾没有斜杠时也不产生双斜杠', () => {
    expect(buildAcpUrl('http://host/api/v1/endpoints/x/proxy')).toBe(
      'ws://host/api/v1/endpoints/x/proxy/acp',
    );
  });

  it('多个尾斜杠也只拼一层', () => {
    expect(buildAcpUrl('http://host/a/b///')).toBe('ws://host/a/b/acp');
  });

  it('非 http(s) 抛 invalid_http_base', () => {
    try {
      buildAcpUrl('ftp://host/x/');
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(TransportError);
      expect((error as TransportError).code).toBe(TransportErrorCode.invalidBase);
    }
  });
});

/* ---------------- 连接 ---------------- */

describe('连接与 initialize', () => {
  it('子协议顺序是 [业务协议, token 子协议]', async () => {
    const harness = makeHarness();
    await connectReady(harness);
    const ws = FakeWebSocket.last();
    expect(ws.protocols).toEqual([
      RUNTIME_ACP_SUBPROTOCOL,
      `monkeyai.token.${ticketOf().ticket}`,
    ]);
  });

  it('initialize 参数完整，并保存 agentCapabilities._meta', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    const init = ws.frames().find(frame => frame.method === 'initialize');
    expect(init?.params).toEqual({
      protocolVersion: 1,
      clientCapabilities: {
        _meta: {
          messageSnapshots: true,
          interactionReplies: true,
          historyHTTP: true,
          queueHTTP: true,
          historyRefresh: true,
          configHTTP: true,
          stateHTTP: true,
          interactionHTTP: true,
        },
      },
    });
    expect(harness.client.phase()).toBe('ready');
    expect(harness.client.capabilities()).toEqual({ terminal: { version: 1 } });
  });

  it('子协议回选不符 → 握手失败', async () => {
    const harness = makeHarness();
    const done = capture(harness.client.connect(MACHINE_ID));
    await flush();
    FakeWebSocket.last().open('monkeyai.something-else');
    await flush();
    expect(await done).toMatchObject({ code: TransportErrorCode.protocolMismatch });
    // 失败但未到上限：进入重连而不是立刻 failed
    expect(harness.client.phase()).toBe('reconnecting');
  });
});

/* ---------------- 请求 / 响应 ---------------- */

describe('JSON-RPC 配对', () => {
  it('按 id 配对，顺序不影响结果', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    ws.clearSent();

    const first = harness.client.request('session/list', {});
    const second = harness.client.request('session/load', { sessionId: 's1' });
    await flush();

    const frames = ws.frames();
    expect(frames.map(frame => frame.method)).toEqual(['session/list', 'session/load']);
    const idOfFirst = frames[0].id as number;
    const idOfSecond = frames[1].id as number;
    expect(idOfSecond).not.toBe(idOfFirst);

    // 倒序应答
    ws.receive({ jsonrpc: '2.0', id: idOfSecond, result: { modes: { currentModeId: 'auto' } } });
    await flush();
    ws.receive({ jsonrpc: '2.0', id: idOfFirst, result: { sessions: [] } });
    await flush();

    await expect(first).resolves.toEqual({ sessions: [] });
    await expect(second).resolves.toEqual({ modes: { currentModeId: 'auto' } });
  });

  it('服务端 error 变成带 code 的拒绝', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    const pending = capture(harness.client.request('session/prompt', { sessionId: 's1' }));
    await flush();
    const frame = ws.lastFrame();
    ws.receive({
      jsonrpc: '2.0',
      id: frame.id,
      error: { code: -32000, message: 'session is busy' },
    });
    await flush();
    expect(await pending).toMatchObject({ code: '-32000', message: 'session is busy' });
  });

  it('超时 reject', async () => {
    const harness = makeHarness();
    await connectReady(harness);
    const pending = capture(harness.client.request('session/list', {}));
    await flush();
    // 普通请求 60 秒超时
    await jest.advanceTimersByTimeAsync(59_000);
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1_100);
    expect(await pending).toMatchObject({ code: AcpClientErrorCode.timeout });
  });

  it('未连接时请求直接拒绝', async () => {
    const harness = makeHarness();
    await expect(harness.client.request('session/list', {})).rejects.toBeInstanceOf(AcpError);
  });

  it('超预算法请求在写 socket 前就拒绝', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    ws.clearSent();
    const huge = { text: 'a'.repeat(REMOTE_ACP_FRAME_BYTES) };
    await expect(harness.client.request('session/prompt', huge)).rejects.toMatchObject({
      code: REMOTE_REQUEST_TOO_LARGE,
    });
    expect(ws.sent).toHaveLength(0);
    // 连接不受影响，后续请求照常
    expect(harness.client.phase()).toBe('ready');
  });
});

/* ---------------- 服务端请求 ---------------- */

describe('服务端请求', () => {
  it('触发 onServerRequest，respond 发出正确响应', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    const seen: Array<{ method: string; rpcId: number | string }> = [];
    const off = harness.client.onServerRequest((method, _params, rpcId) => {
      seen.push({ method, rpcId });
    });

    ws.clearSent();
    ws.receive({
      jsonrpc: '2.0',
      id: 'srv-1',
      method: 'session/request_permission',
      params: { sessionId: 's1' },
    });
    await flush();
    expect(seen).toEqual([{ method: 'session/request_permission', rpcId: 'srv-1' }]);

    harness.client.respond('srv-1', { outcome: { outcome: 'selected', optionId: 'allow_once' } });
    await flush();
    expect(ws.lastFrame()).toEqual({
      jsonrpc: '2.0',
      id: 'srv-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });

    // 已应答的请求不会重复发出
    ws.clearSent();
    harness.client.respond('srv-1', {});
    await flush();
    expect(ws.sent).toHaveLength(0);
    off();
  });

  it('cancelServerRequest 发出 cancelled 结果', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    harness.client.onServerRequest(() => {
      /* 用户没来得及点 */
    });
    ws.clearSent();
    ws.receive({
      jsonrpc: '2.0',
      id: 42,
      method: 'session/question',
      params: { sessionId: 's1' },
    });
    await flush();
    harness.client.cancelServerRequest(42);
    await flush();
    expect(ws.lastFrame()).toEqual({
      jsonrpc: '2.0',
      id: 42,
      result: { outcome: { outcome: 'cancelled' } },
    });
  });

  /*
    以前这里会自动回 cancelled：没人接就当作用户拒绝。

    但那正是「切出去一会儿审批就被自动拒」的来源——列表页卸载聊天页后订阅摘了、
    连接还在，这段时间到达的审批会被悄悄拒掉，且不可恢复。现在改成先压住，
    等订阅者起来再派发。
  */
  it('没有订阅者时先压住，等订阅者出现再派发', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    ws.clearSent();
    const params = { sessionId: 's1', requestId: 'r1' };
    ws.receive({
      jsonrpc: '2.0',
      id: 77,
      method: 'session/request_permission',
      params,
    });
    await flush();
    // 没有订阅者：不发任何应答，把请求留在缓冲区里
    expect(ws.frames().length).toBe(0);

    const seen: unknown[] = [];
    const off = harness.client.onServerRequest((_method, received, rpcId) => {
      seen.push({ received, rpcId });
    });
    await flush();
    // 订阅者一出现就补派
    expect(seen).toEqual([{ received: params, rpcId: 77 }]);
    expect(ws.frames().length).toBe(0);
    off();
  });

  it('压住的请求超过上限时取消最老的一条', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    ws.clearSent();
    for (let index = 0; index < 17; index += 1) {
      ws.receive({
        jsonrpc: '2.0',
        id: 100 + index,
        method: 'session/request_permission',
        params: { sessionId: 's1', requestId: `r${index}` },
      });
    }
    await flush();
    // 只取消最老的 100，其余仍在等
    expect(ws.lastFrame()).toEqual({
      jsonrpc: '2.0',
      id: 100,
      result: { outcome: { outcome: 'cancelled' } },
    });
  });
});

/* ---------------- 通知 ---------------- */

describe('通知分发', () => {
  it('只发给对应订阅者，取消订阅后不再收到', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    const updates: unknown[] = [];
    const states: unknown[] = [];
    const off = harness.client.on('session/update', (_method, params) => {
      updates.push(params);
    });
    harness.client.on('_monkeyai/session/state', (_method, params) => {
      states.push(params);
    });

    ws.receive({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk' } },
    });
    await flush();
    expect(updates).toHaveLength(1);
    expect(states).toHaveLength(0);

    ws.receive({
      jsonrpc: '2.0',
      method: '_monkeyai/session/state',
      params: { sessionId: 's1', eventSeq: 3 },
    });
    await flush();
    expect(states).toHaveLength(1);
    expect(updates).toHaveLength(1);

    off();
    ws.receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1' } });
    await flush();
    expect(updates).toHaveLength(1);
  });

  it('坏帧只改原因，不崩连接', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    expect(() => {
      // 直接绕过 helper 发非 JSON
      (ws as unknown as { emit: (t: string, e: unknown) => void }).emit('message', {
        data: '{not json',
      });
    }).not.toThrow();
    expect(harness.client.phase()).toBe('ready');
    expect(harness.client.reason()).toBe(AcpClientErrorCode.protocol);
  });
});

/* ---------------- 重连状态机 ---------------- */

describe('重连', () => {
  it('断线后 phase 变 reconnecting，重连重新取票', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    expect(harness.provider).toHaveBeenCalledTimes(1);

    ws.serverClose(1006);
    await flush();
    expect(harness.client.phase()).toBe('reconnecting');

    // 第一次退避 1 秒
    await jest.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(harness.provider).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);

    const next = FakeWebSocket.last();
    expect(next).not.toBe(ws);
    next.open();
    await flush();
    const init = next.lastFrame();
    next.receive({ jsonrpc: '2.0', id: init.id, result: { agentCapabilities: { _meta: { a: 1 } } } });
    await flush();
    expect(harness.client.phase()).toBe('ready');
    expect(harness.client.capabilities()).toEqual({ a: 1 });
  });

  it('连续 5 次失败后转 failed 并停止重连', async () => {
    // 用网络类错误：这类才会按退避重试到上限
    const failing = jest.fn<Promise<TicketView>, [string]>().mockRejectedValue(
      new Error('network_error'),
    );
    const harness = makeHarness(failing);
    const first = capture(harness.client.connect(MACHINE_ID));
    await flush();
    expect(await first).toBeInstanceOf(Error);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(harness.client.phase()).toBe('reconnecting');

    // 走完剩下的退避：2s、4s、8s、16s
    for (const step of [2_000, 4_000, 8_000, 16_000]) {
      await jest.advanceTimersByTimeAsync(step);
      await flush();
    }
    expect(failing).toHaveBeenCalledTimes(5);
    expect(harness.client.phase()).toBe('failed');
    // 票据层抛的错误 message 就是错误码，原样透传供界面映射文案
    expect(harness.client.reason()).toBe('network_error');

    // 停止重连：再怎么等都不会再取票
    await jest.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(failing).toHaveBeenCalledTimes(5);
  });

  it('设备离线时立即转 failed，不再重连', async () => {
    /*
      设备离线时服务端每次都回同一个答案，反复重连只是空转，
      还会让界面一直显示「正在重连」，暗示再等一会就好。
    */
    const offline = jest.fn<Promise<TicketView>, [string]>().mockRejectedValue(
      new Error('device_offline'),
    );
    const harness = makeHarness(offline);
    const first = capture(harness.client.connect(MACHINE_ID));
    await flush();
    expect(await first).toBeInstanceOf(Error);

    // 第一次就停：不进入 reconnecting
    expect(harness.client.phase()).toBe('failed');
    expect(harness.client.reason()).toBe('device_offline');
    expect(offline).toHaveBeenCalledTimes(1);

    // 等满整个退避窗口也不再尝试
    await jest.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(offline).toHaveBeenCalledTimes(1);
  });

  it('登录态失效也不重连', async () => {
    const expired = jest.fn<Promise<TicketView>, [string]>().mockRejectedValue(
      new Error('invalid_token'),
    );
    const harness = makeHarness(expired);
    const first = capture(harness.client.connect(MACHINE_ID));
    await flush();
    await first;

    expect(harness.client.phase()).toBe('failed');
    await jest.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('服务端不可达仍然重连', async () => {
    const flaky = jest
      .fn<Promise<TicketView>, [string]>()
      .mockRejectedValueOnce(new Error('network_error'))
      .mockResolvedValue(ticketOf());
    const harness = makeHarness(flaky);
    const first = capture(harness.client.connect(MACHINE_ID));
    await flush();
    await first;
    expect(harness.client.phase()).toBe('reconnecting');

    // 退避后重试并成功
    await jest.advanceTimersByTimeAsync(1_000);
    await flush();
    FakeWebSocket.last().open();
    await flush();
    const init = FakeWebSocket.last().lastFrame();
    FakeWebSocket.last().receive({
      jsonrpc: '2.0',
      id: init.id,
      result: { protocolVersion: 1, agentCapabilities: { _meta: {} } },
    });
    await flush();
    expect(harness.client.phase()).toBe('ready');
  });

  it('手动 connect 可以从 failed 恢复', async () => {
    const provider = jest
      .fn<Promise<TicketView>, [string]>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(ticketOf());
    const harness = makeHarness(provider);
    const first = capture(harness.client.connect(MACHINE_ID));
    await flush();
    expect(await first).toBeInstanceOf(Error);
    for (const step of [2_000, 4_000, 8_000, 16_000]) {
      await jest.advanceTimersByTimeAsync(step);
      await flush();
    }
    expect(harness.client.phase()).toBe('failed');

    const done = harness.client.connect(MACHINE_ID);
    await flush();
    FakeWebSocket.last().open();
    await flush();
    const init = FakeWebSocket.last().lastFrame();
    FakeWebSocket.last().receive({ jsonrpc: '2.0', id: init.id, result: {} });
    await flush();
    await done;
    expect(harness.client.phase()).toBe('ready');
  });

  it('disconnect 之后不再重连，phase 回到 idle', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    ws.serverClose(1006);
    await flush();
    expect(harness.client.phase()).toBe('reconnecting');

    await harness.client.disconnect();
    expect(harness.client.phase()).toBe('idle');
    await jest.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(harness.provider).toHaveBeenCalledTimes(1);
  });

  it('断线时在途请求全部拒绝', async () => {
    const harness = makeHarness();
    const ws = await connectReady(harness);
    const pending = capture(harness.client.request('session/list', {}));
    await flush();
    ws.serverClose(1006);
    await flush();
    expect(await pending).toMatchObject({ code: AcpClientErrorCode.closed });
  });
});
