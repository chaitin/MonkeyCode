/**
 * [INPUT]: 依赖 src/api/session-reads 与 src/session/service，用 mock fetch 代替真实设备。
 * [OUTPUT]: 覆盖 result 外层解包、error 转 ApiError、limit/cursor 传参、URL 与鉴权头。
 * [POS]: M5 读取通道的协议回归；样本形状取自 IMPLEMENTATION-NOTES 4.5。
 * [PROTOCOL]: 该接口成功是 200 + { result }，失败可能是 200 + { error }。
 */

import { ApiError } from '../src/api/http';
import {
  SESSION_READ_PATH,
  readSessionMessages,
  readSessionState,
} from '../src/api/session-reads';
import { createSessionService } from '../src/session/service';
import type { AcpClient } from '../src/services';
import type { TicketView } from '../src/lib/contract';

const HTTP_BASE =
  'http://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/';
const TICKET = 'ticket-value-for-tests-0123456789abcdef';
const SESSION_ID = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';

const HISTORY_RESULT = {
  eventSeq: 85,
  olderCursor: 'cursor-1',
  newerCursor: null,
  toolCalls: {},
  session: { id: SESSION_ID, cwd: 'C:\\work', title: 'New conversation', status: 'idle' },
  messages: [
    { id: 'u1', role: 'user', at: 1792941261487, parts: [{ type: 'text', text: 'hello' }] },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function installFetch(handler: () => Response | Promise<Response>): jest.Mock {
  const mock = jest.fn(handler);
  (global as unknown as { fetch: unknown }).fetch = mock;
  return mock;
}

function transport() {
  return { httpBase: HTTP_BASE, ticket: TICKET };
}

/** 取出最后一次 fetch 的入参与请求体。 */
function lastCall(mock: jest.Mock): {
  url: string;
  init: { headers: Record<string, string>; body: string; method: string };
  body: { method: string; params: Record<string, unknown> };
} {
  const [url, init] = mock.mock.calls[mock.mock.calls.length - 1] as [
    string,
    { headers: Record<string, string>; body: string; method: string },
  ];
  return { url, init, body: JSON.parse(init.body) as { method: string; params: Record<string, unknown> } };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('read/session 请求形状', () => {
  it('拼到 httpBase 下、带 Bearer、只 POST', async () => {
    const mock = installFetch(() => jsonResponse({ result: HISTORY_RESULT }));
    await readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 20 });

    const call = lastCall(mock);
    expect(call.url).toBe(`${HTTP_BASE}read/session`);
    expect(call.url.endsWith(SESSION_READ_PATH)).toBe(true);
    expect(call.init.method).toBe('POST');
    expect(call.init.headers.Authorization).toBe(`Bearer ${TICKET}`);
    expect(call.init.headers['Content-Type']).toBe('application/json');
  });

  it('解掉外层 result 包的一层', async () => {
    installFetch(() => jsonResponse({ result: HISTORY_RESULT }));
    const page = await readSessionMessages(transport(), {
      sessionId: SESSION_ID,
      limit: 20,
    });
    // 拿到的是 result 本身，不是 { result: … }
    expect(page).not.toHaveProperty('result');
    expect(page.eventSeq).toBe(85);
    expect(page.messages).toHaveLength(1);
  });

  it('裸结果（没有 result 外层）也接受', async () => {
    installFetch(() => jsonResponse(HISTORY_RESULT));
    const page = await readSessionMessages(transport(), {
      sessionId: SESSION_ID,
      limit: 20,
    });
    expect(page.eventSeq).toBe(85);
  });

  it('limit 传给 params，首次不带 cursor', async () => {
    const mock = installFetch(() => jsonResponse({ result: HISTORY_RESULT }));
    await readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 30 });

    const { body } = lastCall(mock);
    expect(body.method).toBe('_monkeyai/session/messages');
    expect(body.params).toEqual({ sessionId: SESSION_ID, limit: 30 });
    expect(body.params).not.toHaveProperty('cursor');
  });

  it('翻页时带 cursor', async () => {
    const mock = installFetch(() => jsonResponse({ result: HISTORY_RESULT }));
    await readSessionMessages(transport(), {
      sessionId: SESSION_ID,
      limit: 30,
      cursor: 'cursor-1',
    });
    const { body } = lastCall(mock);
    expect(body.params).toEqual({
      sessionId: SESSION_ID,
      limit: 30,
      cursor: 'cursor-1',
    });
  });

  it('state/get 走同一条通道、方法名不同', async () => {
    const mock = installFetch(() =>
      jsonResponse({ result: { sessionId: SESSION_ID, eventSeq: 85, state: {} } }),
    );
    const state = await readSessionState(transport(), SESSION_ID);
    expect(state.sessionId).toBe(SESSION_ID);
    expect(lastCall(mock).body).toEqual({
      method: '_monkeyai/session/state/get',
      params: { sessionId: SESSION_ID },
    });
  });
});

describe('错误归一', () => {
  it('200 + { error } 转成 ApiError，保留 code 与 message', async () => {
    installFetch(() =>
      jsonResponse({ error: { code: 'permission_denied', message: '无权限读取' } }),
    );
    await expect(
      readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 20 }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      code: 'permission_denied',
      message: '无权限读取',
    });
  });

  it('error 缺 message 时用 code 兜底', async () => {
    installFetch(() => jsonResponse({ error: { code: 'session_not_found' } }));
    await expect(
      readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 20 }),
    ).rejects.toMatchObject({ code: 'session_not_found', message: 'session_not_found' });
  });

  it('HTTP 非 2xx 走 requestJson 的错误路径', async () => {
    installFetch(() =>
      jsonResponse({ error: { code: 'device_offline', message: '设备离线' } }, 403),
    );
    await expect(
      readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 20 }),
    ).rejects.toMatchObject({ code: 'device_offline', status: 403 });
  });

  it('结果为空时报 invalid_response', async () => {
    installFetch(() => jsonResponse({ result: null }));
    const error = await readSessionMessages(transport(), {
      sessionId: SESSION_ID,
      limit: 20,
    }).catch(value => value);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('invalid_response');
  });

  it('结果不是对象时报 invalid_response', async () => {
    installFetch(() => jsonResponse({ result: [1, 2, 3] }));
    await expect(
      readSessionMessages(transport(), { sessionId: SESSION_ID, limit: 20 }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('SessionService', () => {
  /** 泛型方法没法直接 mock：包一层再断言，避免 any。 */
  function requestStub(result: unknown): jest.Mock {
    return jest.fn(async () => result);
  }

  function stubClient(
    overrides: Partial<AcpClient> = {},
    requestResult: unknown = {},
  ): AcpClient {
    const client: AcpClient = {
      connect: jest.fn(async () => undefined),
      disconnect: jest.fn(async () => undefined),
      phase: () => 'ready',
      reason: () => undefined,
      state: () => ({ machineId: 'm', phase: 'ready' }),
      capabilities: () => ({}),
      request: requestStub(requestResult) as unknown as AcpClient['request'],
      on: () => () => undefined,
      onServerRequest: () => () => undefined,
      respond: () => undefined,
      cancelServerRequest: () => undefined,
      ...overrides,
    };
    return client;
  }

  const ticket: TicketView = {
    connectionId: '11111111-1111-4111-8111-111111111111',
    machineId: '82bd4951-1fee-4689-aed4-6e57de26567a',
    httpBase: HTTP_BASE,
    ticket: TICKET,
    version: 1,
    remainingMs: 60_000,
    scopes: ['session:read'],
  };

  function makeService(client: AcpClient, defaultLimit?: number) {
    // 每次读取都重新取票：这里统计调用次数
    const getTicket = jest.fn(async () => ticket);
    return {
      service: createSessionService({ client, getTicket, defaultLimit }),
      getTicket,
    };
  }

  it('list 解 { sessions: [...] } 并归一 _meta', async () => {
    const client = stubClient(
      {},
      {
        sessions: [
          {
            sessionId: SESSION_ID,
            cwd: 'C:\\work',
            title: 'New conversation',
            updatedAt: '2026-10-25T15:14:30.823Z',
            _meta: { status: 'idle', isDefaultWorkspace: true, titleSource: 'agent' },
          },
        ],
      },
    );
    const { service } = makeService(client);
    const sessions = await service.list();

    expect(client.request).toHaveBeenCalledWith('session/list', {});
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId: SESSION_ID,
      status: 'idle',
      isDefaultWorkspace: true,
      titleSource: 'agent',
    });
  });

  it('load 传 mcpServers 空数组并返回 modes', async () => {
    const client = stubClient(
      {},
      {
        modes: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: '自动' }] },
        _meta: { eventSeq: 85, history: { transport: 'http' } },
      },
    );
    const { service } = makeService(client);
    const modes = await service.load(SESSION_ID, 'C:\\work');

    expect(client.request).toHaveBeenCalledWith('session/load', {
      sessionId: SESSION_ID,
      cwd: 'C:\\work',
      mcpServers: [],
    });
    expect(modes.currentModeId).toBe('auto');
  });

  it('history 走 HTTP（不回放 ACP），每次重新取票', async () => {
    const client = stubClient();
    const { service, getTicket } = makeService(client, 25);
    const mock = installFetch(() => jsonResponse({ result: HISTORY_RESULT }));

    const page = await service.history(SESSION_ID);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(getTicket).toHaveBeenCalledTimes(1);
    // 历史不经过 ACP
    expect(client.request).not.toHaveBeenCalled();
    expect(lastCall(mock).body.params).toEqual({ sessionId: SESSION_ID, limit: 25, _meta: {reading: 'tail'} });
    expect(page.messages[0].id).toBe('u1');
    expect(page.olderCursor).toBe('cursor-1');
    expect(page.eventSeq).toBe(85);
  });

  it('history 的 limit 缺省用 30，非法值下限为 1', async () => {
    const { service } = makeService(stubClient());
    const mock = installFetch(() => jsonResponse({ result: HISTORY_RESULT }));

    await service.history(SESSION_ID);
    expect(lastCall(mock).body.params.limit).toBe(30);

    await service.history(SESSION_ID, 0);
    expect(lastCall(mock).body.params.limit).toBe(1);
  });

  it('older 用 cursor 翻页并返回更早的游标', async () => {
    const { service } = makeService(stubClient(), 20);
    const mock = installFetch(() =>
      jsonResponse({ result: { ...HISTORY_RESULT, olderCursor: 'cursor-0' } }),
    );

    const page = await service.older(SESSION_ID, 'cursor-1');
    expect(lastCall(mock).body.params).toEqual({
      _meta: {reading: 'page'},
      sessionId: SESSION_ID,
      limit: 20,
      cursor: 'cursor-1',
    });
    expect(page.olderCursor).toBe('cursor-0');
  });

  it('读取失败把 ApiError 透给调用方', async () => {
    const { service } = makeService(stubClient());
    installFetch(() => jsonResponse({ error: { code: 'read_too_large' } }));
    await expect(service.history(SESSION_ID)).rejects.toMatchObject({
      code: 'read_too_large',
    });
  });

  it('queue 走数据通道的 get，并归一出快照', async () => {
    const { service } = makeService(stubClient());
    const mock = installFetch(() =>
      jsonResponse({
        result: {
          sessionId: SESSION_ID,
          eventSeq: 42,
          queue: {
            paused: true,
            messages: [
              {
                id: 'q1',
                text: '电脑端排的那条',
                attachments: [{ name: 'log.txt', path: 'uploads/log.txt', isImage: false }],
              },
            ],
          },
        },
      }),
    );

    const snapshot = await service.queue!(SESSION_ID);

    expect(lastCall(mock).body).toEqual({
      method: '_monkeyai/session/queue',
      params: { sessionId: SESSION_ID, action: 'get' },
    });
    expect(snapshot).toMatchObject({
      eventSeq: 42,
      paused: true,
      messages: [{ id: 'q1', text: '电脑端排的那条', attachments: ['log.txt'] }],
    });
  });

  it('queue 读不到正文时退回 ACP 的 get', async () => {
    installFetch(() => jsonResponse({ error: { code: 'session_reads_unavailable' } }));
    const client = stubClient(
      {},
      {
        sessionId: SESSION_ID,
        eventSeq: 7,
        queue: { paused: false, messages: [{ id: 'q2', text: '本地回落', attachments: [] }] },
      },
    );
    const { service } = makeService(client);

    const snapshot = await service.queue!(SESSION_ID);

    expect(client.request).toHaveBeenCalledWith('_monkeyai/session/queue', {
      sessionId: SESSION_ID,
      action: 'get',
    });
    expect(snapshot.messages.map(message => message.text)).toEqual(['本地回落']);
  });

  it('queue 响应缺 messages 时抛错，不把队列当成空的', async () => {
    installFetch(() => jsonResponse({ result: { sessionId: SESSION_ID, eventSeq: 1 } }));
    const { service } = makeService(stubClient({}, {}));
    await expect(service.queue!(SESSION_ID)).rejects.toThrow('queue.messages');
  });
});
