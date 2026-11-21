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

// 三个身份字段都必须是 UUID：parseDeviceFileRef 按协议校验格式
const REF: DeviceFileRef = {
  serverId: '10000000-0000-4000-8000-000000000001',
  userId: '10000000-0000-4000-8000-000000000002',
  machineId: '10000000-0000-4000-8000-000000000003',
  sessionId: 'session-1',
  // 相对工作区的路径；绝对路径以 / 开头时分段会出现空段，parseDeviceFileRef 会拒绝
  path: 'home/me/notes.md',
};

const TICKET: TicketView = {
  connectionId: 'conn-1',
  machineId: 'machine-1',
  // httpBase 必须正好指向本设备的代理前缀，否则 fileTarget 会拒绝
  httpBase:
    'http://115.159.57.250/api/v1/endpoints/10000000-0000-4000-8000-000000000003/proxy/',
  ticket: 'ticket-value-for-tests-0123456789abcdef',
  version: 1,
  remainingMs: 60_000,
  scopes: ['session:read', 'files:read'],
};


/** 构造一份远程执行设备签发的 grant，形状与 filegrant.Link 一致。 */
function remoteGrant(ref: DeviceFileRef): { url: string; fileRef: DeviceFileRef; expires_at: string; expires_in: number } {
  const claims = {
    type: 'monkeyai.file-grant.v1',
    version: 1,
    purpose: 'download',
    session_id: ref.sessionId,
    path: ref.path,
    authorization: {
      server_id: ref.serverId,
      owner_user_id: ref.userId,
      machine_id: ref.machineId,
    },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(claims));
  // base64url，无填充
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const payload = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const signature = 'a'.repeat(86);
  const grant = `fg1.${payload}.${signature}`;
  const encodedPath = ref.path.split('/').map(encodeURIComponent).join('/');
  return {
    url: `https://files.example.com/endpoints/${ref.machineId}/files/${grant}/${encodedPath}`,
    fileRef: ref,
    expires_at: new Date(Date.now() + 300_000).toISOString(),
    expires_in: 300,
  };
}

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
      state: () => ({ machineId: REF.machineId, phase: 'ready' as const }),
      capabilities: () => ({}),
      request: request as unknown as AcpClient['request'],
      on: () => () => undefined,
      onServerRequest: () => () => undefined,
      respond: () => undefined,
      cancelServerRequest: () => undefined,
    } as unknown as AcpClient;
    return { client, request };
  }

  it('发 fileRef 与 purpose=download，返回可直接请求的目标', async () => {
    const { client, request } = makeClient({ url: 'https://device/files/abc' });
    const service = createSessionService({ client, getTicket: async () => TICKET });

    // 没有 fileRef 的是本机签名链接：原样使用，不带认证头
    await expect(service.fileLink!(REF)).resolves.toEqual({
      url: 'https://device/files/abc',
    });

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
    await expect(service.fileLink!(REF)).rejects.toThrow('文件链接无效');
  });

  it('远程 grant 归一到本机代理前缀并带设备票据', async () => {
    const grant = remoteGrant(REF);
    const { client } = makeClient(grant);
    const service = createSessionService({ client, getTicket: async () => TICKET });

    const target = await service.fileLink!(REF);
    // 签发链接指向 files_origin，实际请求必须打到可信的 httpBase
    expect(target.url).toBe(
      `${TICKET.httpBase}files/${grant.url.split('/files/')[1]}`,
    );
    expect(target.authorization).toBe(`Bearer ${TICKET.ticket}`);
  });

  it('把执行端给的大小与修改时间带出来，供缓存键使用', async () => {
    const grant = { ...remoteGrant(REF), size: 2048, mtimeMs: 1_700_000_000_000 };
    const { client } = makeClient(grant);
    const service = createSessionService({ client, getTicket: async () => TICKET });
    await expect(service.fileLink!(REF)).resolves.toMatchObject({
      size: 2048,
      mtimeMs: 1_700_000_000_000,
    });
  });

  it('大小字段类型不对时当作没给，不因此拒绝整条链接', async () => {
    const grant = { ...remoteGrant(REF), size: 'big', mtimeMs: null };
    const { client } = makeClient(grant);
    const service = createSessionService({ client, getTicket: async () => TICKET });
    const target = await service.fileLink!(REF);
    expect(target.size).toBeUndefined();
    expect(target.mtimeMs).toBeUndefined();
  });

  it('老执行端不返回大小时，用 workspace/stat 补上，保证缓存键算得出来', async () => {
    const grant = remoteGrant(REF); // 没有 size / mtimeMs
    const request = jest.fn(async (method: string) => {
      if (method === '_monkeyai/workspace/stat') {
        return { path: REF.path, exists: true, size: 4096, mtimeMs: 1_700_000_000_123 };
      }
      return grant;
    });
    const client = {
      connect: jest.fn(async () => undefined),
      disconnect: jest.fn(async () => undefined),
      phase: () => 'ready' as const,
      reason: () => undefined,
      state: () => ({ machineId: REF.machineId, phase: 'ready' as const }),
      capabilities: () => ({}),
      request: request as unknown as AcpClient['request'],
      on: () => () => undefined,
      onServerRequest: () => () => undefined,
      respond: () => undefined,
      cancelServerRequest: () => undefined,
    } as unknown as AcpClient;
    const service = createSessionService({ client, getTicket: async () => TICKET });

    await expect(service.fileLink!(REF)).resolves.toMatchObject({
      size: 4096,
      mtimeMs: 1_700_000_000_123,
    });
    // 只用已有的 stat 通道，不做第二次签发
    expect(request.mock.calls.map(call => call[0])).toEqual([
      '_monkeyai/files/link',
      '_monkeyai/workspace/stat',
    ]);
  });

  it('stat 也拿不到时保持无大小，退化成每次都下载', async () => {
    const grant = remoteGrant(REF);
    const request = jest.fn(async (method: string) => {
      if (method === '_monkeyai/workspace/stat') throw new Error('stat_failed');
      return grant;
    });
    const client = {
      connect: jest.fn(async () => undefined),
      disconnect: jest.fn(async () => undefined),
      phase: () => 'ready' as const,
      reason: () => undefined,
      state: () => ({ machineId: REF.machineId, phase: 'ready' as const }),
      capabilities: () => ({}),
      request: request as unknown as AcpClient['request'],
      on: () => () => undefined,
      onServerRequest: () => () => undefined,
      respond: () => undefined,
      cancelServerRequest: () => undefined,
    } as unknown as AcpClient;
    const service = createSessionService({ client, getTicket: async () => TICKET });

    const target = await service.fileLink!(REF);
    expect(target.size).toBeUndefined();
  });

  it('claim 里的机器或路径对不上时拒绝，不照单全收设备返回的链接', async () => {
    const grant = remoteGrant(REF);
    // 换成另一台设备的 claim
    const tampered = { ...grant, fileRef: { ...REF, machineId: '10000000-0000-4000-8000-000000000009' } };
    const { client } = makeClient(tampered);
    const service = createSessionService({ client, getTicket: async () => TICKET });
    await expect(service.fileLink!(REF)).rejects.toThrow();
  });
});
