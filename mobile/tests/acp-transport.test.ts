/**
 * [INPUT]: 依赖 src/acp/transport 与自写的 FakeWebSocket。
 * [OUTPUT]: 覆盖握手超时、子协议回选校验、出站帧预算、close 幂等与主动关闭不上报。
 * [POS]: 纯传输层回归测试；不涉及 JSON-RPC 语义。
 * [PROTOCOL]: 子协议与帧上限见 src/config.ts。
 */

import {
  buildAcpUrl,
  openTransport,
  TRANSPORT_CONNECT_TIMEOUT_MS,
  hasNonDefaultPort,
  handshakeStatus,
  TransportErrorCode,
  type Transport,
  type TransportError,
  type TransportCloseInfo,
} from '../src/acp/transport';
import { FrameTooLargeError } from '../src/acp/frame';
import { REMOTE_ACP_FRAME_BYTES, RUNTIME_ACP_SUBPROTOCOL } from '../src/config';
import { Platform } from 'react-native';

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

  open(selected: string = RUNTIME_ACP_SUBPROTOCOL): void {
    this.protocol = selected;
    this.emit('open', {});
  }

  emitMessage(data: unknown): void {
    this.emit('message', { data });
  }

  serverClose(code = 1006, reason = 'gone'): void {
    this.emit('close', { code, reason, wasClean: false });
  }

  /** 模拟握手期的 error 事件；鸿蒙会把 HTTP 状态码塞在 message 里。 */
  serverError(message: string): void {
    this.emit('error', { message });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

/* ---------------- 夹具 ---------------- */

const HTTP_BASE = 'http://115.159.57.250/api/v1/endpoints/82bd4951/proxy/';
const TICKET = 'ticket_0123456789012345678901234567890123456';

interface Harness {
  transport: Transport;
  messages: string[];
  closes: TransportCloseInfo[];
  errors: Error[];
}

function open(): Harness {
  const harness: Harness = {
    transport: undefined as unknown as Transport,
    messages: [],
    closes: [],
    errors: [],
  };
  harness.transport = openTransport({
    httpBase: HTTP_BASE,
    ticket: TICKET,
    onMessage: text => harness.messages.push(text),
    onClose: info => harness.closes.push(info),
    onError: error => harness.errors.push(error),
  });
  return harness;
}

/** 等到握手完成（open 后 promise 结算需要一个微任务）。 */
async function handshake(harness: Harness): Promise<FakeWebSocket> {
  const ws = FakeWebSocket.last();
  ws.open();
  await harness.transport.opened;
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

/* ---------------- 用例 ---------------- */

describe('openTransport', () => {
  it('用 buildAcpUrl 的结果建连，子协议顺序正确', () => {
    const harness = open();
    const ws = FakeWebSocket.last();
    expect(ws.url).toBe(buildAcpUrl(HTTP_BASE));
    expect(ws.protocols).toEqual([RUNTIME_ACP_SUBPROTOCOL, `monkeyai.token.${TICKET}`]);
    // 主动关闭会让 opened 以 not_open 结算，先挂上处理避免未处理拒绝
    harness.transport.opened.catch(() => undefined);
    harness.transport.close();
  });

  it('握手超过 10 秒按 connect_timeout 失败', async () => {
    const harness = open();
    const opened = harness.transport.opened.catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(TRANSPORT_CONNECT_TIMEOUT_MS - 1);
    let settled = false;
    opened.then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    const error = await opened;
    expect(error).toMatchObject({ code: TransportErrorCode.connectTimeout });
  });

  it('服务端回选其它子协议 → protocol_mismatch', async () => {
    const harness = open();
    const opened = harness.transport.opened.catch((error: Error) => error);
    FakeWebSocket.last().open('monkeyai.legacy');
    const error = await opened;
    expect(error).toMatchObject({ code: TransportErrorCode.protocolMismatch });
    // 握手失败后连接已被关闭，不再向上报 onClose
    expect(harness.closes).toHaveLength(0);
  });

  /*
    鸿蒙（RNOH 的 WebSocketTurboModule）把 open 事件里的 protocol 硬编码成空串，
    读不到协商结果。此时不能当成「服务端没协商」——握手能 open 就说明服务端
    接受了客户端提的子协议。这条用例锁住「空串放行、真错误照报」的分界。
  */
  it('运行时不上报子协议（鸿蒙）→ 按握手成功处理', async () => {
    const harness = open();
    const opened = harness.transport.opened;
    FakeWebSocket.last().open('');
    await expect(opened).resolves.toBeUndefined();
    // 放行后还能正常收发
    FakeWebSocket.last().emitMessage('{"jsonrpc":"2.0","method":"ping"}');
    expect(harness.messages).toHaveLength(1);
  });

  it('握手成功后 forward 文本帧', async () => {
    const harness = open();
    await handshake(harness);
    FakeWebSocket.last().emitMessage('{"jsonrpc":"2.0","method":"ping"}');
    expect(harness.messages).toEqual(['{"jsonrpc":"2.0","method":"ping"}']);
  });

  it('非文本帧走 onError 而不是 onMessage', async () => {
    const harness = open();
    await handshake(harness);
    FakeWebSocket.last().emitMessage(42);
    expect(harness.messages).toHaveLength(0);
    expect(harness.errors[0]).toMatchObject({ code: TransportErrorCode.invalidFrame });
  });

  it('未握手就 send 抛 transport_not_open', () => {
    const harness = open();
    expect(() => harness.transport.send({ a: 1 })).toThrow(
      expect.objectContaining({ code: TransportErrorCode.notOpen }) as Error,
    );
  });

  it('send 前检查帧预算', async () => {
    const harness = open();
    const ws = await handshake(harness);
    const tooBig = { text: 'a'.repeat(REMOTE_ACP_FRAME_BYTES) };
    let thrown: unknown;
    try {
      harness.transport.send(tooBig);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FrameTooLargeError);
    expect((thrown as FrameTooLargeError).bytes).toBeGreaterThan(REMOTE_ACP_FRAME_BYTES);
    // 超限帧不会写进 socket
    expect(ws.sent).toHaveLength(0);

    harness.transport.send({ ok: true });
    expect(ws.sent).toHaveLength(1);
  });

  it('服务端关闭上报 onClose，主动 close 不上报且幂等', async () => {
    const harness = open();
    await handshake(harness);
    harness.transport.close();
    harness.transport.close();
    expect(harness.closes).toHaveLength(0);

    const second = open();
    const ws = await handshake(second);
    ws.serverClose(1006, 'network down');
    expect(second.closes).toEqual([{ code: 1006, reason: 'network down', wasClean: false }]);
  });

  it('close 时未握手则 opened 以 transport_not_open 结算', async () => {
    const harness = open();
    const opened = harness.transport.opened.catch((error: Error) => error);
    harness.transport.close();
    expect(await opened).toMatchObject({ code: TransportErrorCode.notOpen });
  });
});

/*
  升级请求被服务端按普通 HTTP 拒掉（4xx/5xx）时，close 事件恒为 1006，
  状态码只出现在 error 事件的 message 里（鸿蒙形如 {"code":200,"data":"403"}）。
  丢掉它就永远只能说「closed before open」，用户也不知道是服务器拒的。
*/
describe('握手被 HTTP 拒绝', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  /** 非默认端口，才能谈得上「丢端口」 */
  const PORTED_BASE = 'http://10.55.32.106:8980/api/v1/endpoints/x/proxy/';

  function openWith(httpBase: string): Harness {
    const harness: Harness = {
      transport: undefined as unknown as Transport,
      messages: [],
      closes: [],
      errors: [],
    };
    harness.transport = openTransport({
      httpBase,
      ticket: TICKET,
      onMessage: text => harness.messages.push(text),
      onClose: info => harness.closes.push(info),
      onError: error => harness.errors.push(error),
    });
    return harness;
  }

  it('只有 close 时不带状态码，仍是 transport_not_open', async () => {
    const harness = openWith(PORTED_BASE);
    const opened = harness.transport.opened.catch((error: TransportError) => error);
    FakeWebSocket.last().serverClose(1006);
    expect(await opened).toMatchObject({ code: TransportErrorCode.notOpen });
  });

  it('鸿蒙丢端口 + 403 → handshake_origin_port，并带状态码', async () => {
    (Platform as { OS: string }).OS = 'harmony';
    const harness = openWith(PORTED_BASE);
    const opened = harness.transport.opened.catch((error: TransportError) => error);
    const ws = FakeWebSocket.last();
    ws.serverError('{"code":200,"data":"403"}');
    ws.serverClose(1006);
    expect(await opened).toMatchObject({
      code: TransportErrorCode.originPort,
      status: 403,
    });
  });

  it('非鸿蒙的 403 只报 handshake_rejected，不猜成因', async () => {
    (Platform as { OS: string }).OS = 'android';
    const harness = openWith(PORTED_BASE);
    const opened = harness.transport.opened.catch((error: TransportError) => error);
    const ws = FakeWebSocket.last();
    ws.serverError('{"code":200,"data":"403"}');
    ws.serverClose(1006);
    expect(await opened).toMatchObject({
      code: TransportErrorCode.rejected,
      status: 403,
    });
  });

  it('默认端口上即使鸿蒙也不归到丢端口', async () => {
    (Platform as { OS: string }).OS = 'harmony';
    const harness = openWith('http://control.example.com/api/v1/endpoints/x/proxy/');
    const opened = harness.transport.opened.catch((error: TransportError) => error);
    const ws = FakeWebSocket.last();
    ws.serverError('{"code":200,"data":"403"}');
    ws.serverClose(1006);
    expect(await opened).toMatchObject({ code: TransportErrorCode.rejected });
  });

  it('从 message 里取 4xx/5xx，不把 200 当状态', () => {
    expect(handshakeStatus('{"code":200,"data":"403"}')).toBe(403);
    expect(handshakeStatus('{"code":200,"data":502}')).toBe(502);
    expect(handshakeStatus('WebSocket connection failed: 401')).toBe(401);
    // code 恒为 200，不能被当成「状态 200」
    expect(handshakeStatus('{"code":200,"data":"0"}')).toBeNull();
    expect(handshakeStatus('boom')).toBeNull();
    expect(handshakeStatus(null)).toBeNull();
  });

  it('只把非默认端口算作需要它的地址', () => {
    expect(hasNonDefaultPort('http://host:8980/x')).toBe(true);
    expect(hasNonDefaultPort('https://host:8443/x')).toBe(true);
    expect(hasNonDefaultPort('http://host:80/x')).toBe(false);
    expect(hasNonDefaultPort('https://host:443/x')).toBe(false);
    expect(hasNonDefaultPort('https://host/x')).toBe(false);
  });
});
