/**
 * [INPUT]: 依赖 src/session/normalize 的 fileRef 归一与 AcpSessionService.fileLink。
 * [OUTPUT]: 覆盖远端 file part 的归一，以及 `_monkeyai/files/link` 的请求与解包。
 * [POS]: T17 的协议层回归；远端附件没有本地路径，只能靠 fileRef 换 URL。
 */

import { normalizeMessage } from '../src/session/normalize';
import { createSessionService } from '../src/session/service';
import type { AcpClient } from '../src/services';
import type { TicketView } from '../src/lib/contract';
import type { DeviceFileRef } from '../src/types';

const REF: DeviceFileRef = {
  serverId: 'srv-1',
  userId: 'user-1',
  machineId: 'machine-1',
  sessionId: 'session-1',
  path: '/home/me/notes.md',
};

const TICKET: TicketView = {
  connectionId: 'conn-1',
  machineId: 'machine-1',
  httpBase:
    'http://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/',
  ticket: 'ticket-value-for-tests-0123456789abcdef',
  version: 1,
  remainingMs: 60_000,
  scopes: ['session:read', 'files:read'],
};

describe('file part 的归一（T17）', () => {
  it('远端附件带 fileRef 时保留它，uri 为空', () => {
    const message = normalizeMessage({
      id: 'a1',
      role: 'user',
      at: 1,
      parts: [{ type: 'file', name: 'notes.md', uri: '', fileRef: REF }],
    });
    const part = message?.parts[0];
    expect(part).toMatchObject({ type: 'file', name: 'notes.md', fileRef: REF });
  });

  it('本地附件只有 uri，不产生 fileRef', () => {
    const message = normalizeMessage({
      id: 'a1',
      role: 'user',
      at: 1,
      parts: [{ type: 'file', name: 'a.png', uri: 'file:///a.png' }],
    });
    expect(message?.parts[0]).toEqual({
      type: 'file',
      name: 'a.png',
      uri: 'file:///a.png',
    });
  });

  it('fileRef 缺字段时整条丢弃：换不到链接，留着只会让人以为能点', () => {
    const message = normalizeMessage({
      id: 'a1',
      role: 'user',
      at: 1,
      parts: [
        {
          type: 'file',
          name: 'x.md',
          uri: '',
          // 少 machineId
          fileRef: { ...REF, machineId: '' },
        },
      ],
    });
    expect(message?.parts[0]).toEqual({ type: 'file', name: 'x.md', uri: '' });
  });
});

describe('fileLink（_monkeyai/files/link）', () => {
  function makeClient(response: unknown): {
    client: AcpClient;
    request: jest.Mock;
  } {
    const request = jest.fn(async () => response);
    const client = {
      connect: jest.fn(async () => undefined),
      disconnect: jest.fn(async () => undefined),
      phase: () => 'ready' as const,
      reason: () => undefined,
      state: () => ({ machineId: 'machine-1', phase: 'ready' as const }),
      capabilities: () => ({}),
      request: request as unknown as AcpClient['request'],
      on: () => () => undefined,
      onServerRequest: () => () => undefined,
      respond: () => undefined,
      cancelServerRequest: () => undefined,
    } as unknown as AcpClient;
    return { client, request };
  }

  it('发 fileRef 与 purpose=download，返回 URL', async () => {
    const { client, request } = makeClient({ url: 'https://device/files/abc' });
    const service = createSessionService({ client, getTicket: async () => TICKET });

    await expect(service.fileLink!(REF)).resolves.toBe('https://device/files/abc');

    const [method, params] = request.mock.calls[0] as [string, Record<string, unknown>];
    expect(method).toBe('_monkeyai/files/link');
    expect(params.fileRef).toEqual(REF);
    // 附件是给人看的，走 download 而不是内部 resource
    expect(params.purpose).toBe('download');
    // 远程写操作要带幂等键
    expect(params._meta).toMatchObject({ operationId: expect.any(String) });
  });

  it('服务端没给 url 时报错，不返回空串', async () => {
    const { client } = makeClient({ expires_in: 300 });
    const service = createSessionService({ client, getTicket: async () => TICKET });
    await expect(service.fileLink!(REF)).rejects.toThrow('没有返回下载地址');
  });
});
