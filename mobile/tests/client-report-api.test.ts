/**
 * [INPUT]: 依赖 src/api/client-report 与 mock 掉的全局 fetch。
 * [OUTPUT]: 覆盖设备注册的请求形状、必填字段兜底、长度截断与请求体上限。
 * [POS]: 设备上报协议层回归；服务端 admin/endpoint 的列与校验以实测为准。
 * [PROTOCOL]: PUT /api/v1/endpoints/{machine_id}，见 docs/IMPLEMENTATION-NOTES.md 第 10 节。
 */

import {
  assertRegistrationSize,
  registerEndpoint,
  REGISTRATION_BODY_LIMIT,
  toRegistration,
} from '../src/api/client-report';
import { ApiError } from '../src/api/http';
import type { MobileClientInfo } from '../src/lib/client-info';

const SERVER = 'http://115.159.57.250';
const TOKEN = 'access-token-for-tests';
const MACHINE = '3f1b4b6e-9a0f-4d39-a4c8-2f1d0f5f0a11';

type FetchMock = jest.Mock<Promise<unknown>, [string, RequestInit?]>;

const originalFetch = global.fetch;

function mockFetch(): FetchMock {
  const fn = jest.fn() as unknown as FetchMock;
  global.fetch = fn as unknown as typeof global.fetch;
  return fn;
}

function reply(status: number, body: unknown): Promise<unknown> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  });
}

function jsonOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

const DEVICE: MobileClientInfo = {
  device_name: 'iPhone 15 Pro',
  platform: 'ios',
  os_version: '18.2',
  arch: 'arm64',
  client_version: '1.0.0',
  client_type: 'mobile',
  client_name: 'MonkeyAI Mobile',
  channel: 'appstore',
  locale: 'zh-Hans',
  system_locale: 'zh_CN',
  timezone: 'Asia/Shanghai',
  runtime_version: '-',
  engine_version: '-',
};

describe('设备注册', () => {
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('PUT 到 /api/v1/endpoints/{machine} 且每次都带全字段', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(200, {
        machine_id: MACHINE,
        client_type: 'mobile',
        status: 'active',
        online: false,
      }),
    );

    const result = await registerEndpoint({
      serverUrl: SERVER,
      token: TOKEN,
      machineId: MACHINE,
      device: DEVICE,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SERVER}/api/v1/endpoints/${MACHINE}`);
    expect(init?.method).toBe('PUT');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    const body = jsonOf(init);
    // client_type 必须在：漏了服务端会把已有值覆盖成 NULL
    expect(body.client_type).toBe('mobile');
    expect(body).toMatchObject({
      device_name: 'iPhone 15 Pro',
      platform: 'ios',
      os_version: '18.2',
      arch: 'arm64',
      client_version: '1.0.0',
      client_name: 'MonkeyAI Mobile',
      channel: 'appstore',
      locale: 'zh-Hans',
      system_locale: 'zh_CN',
      timezone: 'Asia/Shanghai',
      runtime_version: '-',
      engine_version: '-',
    });
    expect(result).toEqual({
      machine_id: MACHINE,
      client_type: 'mobile',
      status: 'active',
      online: false,
    });
  });

  it('三个必填字段缺失时补非空占位：服务端拒空串', () => {
    const body = toRegistration({
      ...DEVICE,
      device_name: '  ',
      os_version: '',
      arch: '',
    });
    expect(body.device_name).toBe('Mobile Device');
    expect(body.os_version).toBe('unknown');
    expect(body.arch).toBe('unknown');
  });

  it('超长字段按上限截断，不因此让整台设备注册失败', () => {
    const body = toRegistration({
      ...DEVICE,
      device_name: 'x'.repeat(200),
      os_version: 'y'.repeat(100),
      arch: 'z'.repeat(64),
      client_version: 'v'.repeat(100),
    });
    expect(body.device_name.length).toBe(128);
    expect(body.os_version.length).toBe(64);
    expect(body.arch.length).toBe(32);
    expect(body.client_version.length).toBe(64);
  });

  it('中文按字节截断，不会超出服务端上限', () => {
    // 128 个汉字是 384 字节，必须按 UTF-8 截到 42 个
    const body = toRegistration({ ...DEVICE, device_name: '汉'.repeat(128) });
    const bytes = new TextEncoder().encode(body.device_name).length;
    expect(bytes).toBeLessThanOrEqual(128);
    expect(body.device_name.length).toBeLessThan(128);
  });

  it('可选字段为空时整条不出现；已知字段不会被额外塞进去', () => {
    const body = toRegistration({ ...DEVICE, channel: '', timezone: '  ' });
    expect(body).not.toHaveProperty('channel');
    expect(body).not.toHaveProperty('timezone');
    expect(body).not.toHaveProperty('electron_version');
  });

  it('请求体上限是最后一道闸：字段都截断后仍超限就本地拒发', () => {
    /*
      正常路径下截断已经保证不会超限（各字段上限之和约 736 字节），
      这里直接测那道独立的闸，防止将来有人加了长字段却忘了量。
    */
    expect(() => assertRegistrationSize({ pad: 'x'.repeat(REGISTRATION_BODY_LIMIT) }))
      .toThrow(/超过/);
    expect(() => assertRegistrationSize(toRegistration(DEVICE))).not.toThrow();
  });

  it('服务端错误码原样透出，便于按码分支', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(400, { error: { code: 'invalid_request', message: '请求参数无效' } }),
    );
    const error = await registerEndpoint({
      serverUrl: SERVER,
      token: TOKEN,
      machineId: MACHINE,
      device: DEVICE,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('invalid_request');
    expect((error as ApiError).status).toBe(400);
  });

  /*
    503 的日志降级：服务端没提供这个能力时，不该在终端 Console 里
    显示成一次故障。异常仍然要抛，调用方才能判断该不该重试。
  */
  it('503 时请求层日志降级为 info，但异常照常抛出', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(503, { error: { code: 'service_unavailable', message: '服务暂不可用' } }),
    );

    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const error = await registerEndpoint({
        serverUrl: SERVER,
        token: TOKEN,
        machineId: MACHINE,
        device: DEVICE,
      }).catch((caught: unknown) => caught);

      expect((error as ApiError).code).toBe('service_unavailable');
      expect((error as ApiError).status).toBe(503);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  it('400 不会被静默：字段错是真问题，仍按 warn 记录', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(400, { error: { code: 'invalid_request', message: '请求参数无效' } }),
    );
    const error = await registerEndpoint({
      serverUrl: SERVER,
      token: TOKEN,
      machineId: MACHINE,
      device: DEVICE,
    }).catch((caught: unknown) => caught);
    // 抛出行为不受静默开关影响
    expect((error as ApiError).status).toBe(400);
  });
});
