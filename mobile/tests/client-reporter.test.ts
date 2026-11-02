/**
 * [INPUT]: 依赖 src/report/reporter 与注入的假接口，不碰真实网络。
 * [OUTPUT]: 覆盖「登录后注册设备」的核心行为：时机、去重、换账号、失败处理。
 * [POS]: 设备上报编排层回归；手机上只做这件事，所以这些就是全部。
 * [PROTOCOL]: 只调 PUT /api/v1/endpoints/{machine}；不发任何会话或轮次请求。
 */

import { ApiError } from '../src/api/http';
import type { MobileClientInfo } from '../src/lib/client-info';
import type { KeyValueStore } from '../src/lib/secure-store';
import {
  EndpointPublisher,
  type EndpointPublisherOptions,
} from '../src/report/reporter';

const SERVER = 'http://115.159.57.250';
const MACHINE = '3f1b4b6e-9a0f-4d39-a4c8-2f1d0f5f0a11';

const INFO: MobileClientInfo = {
  device_name: 'MEIZU 18',
  platform: 'android',
  os_version: '13',
  arch: 'arm64-v8a',
  client_version: '1.0.0',
  client_type: 'mobile',
  client_name: 'MonkeyAI Mobile',
  channel: 'playstore',
  runtime_version: '-',
  engine_version: '-',
};

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & {
  dump(): Record<string, string>;
} {
  const map = new Map(Object.entries(initial));
  return {
    getItem: async key => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async key => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map),
  };
}

function makeApi() {
  return {
    register: jest.fn(async (_options: any) => ({
      client_type: 'mobile',
      status: 'active',
    })),
  };
}

function makePublisher(
  overrides: Partial<EndpointPublisherOptions> = {},
  api = makeApi(),
  storage = memoryStore(),
): {
  publisher: EndpointPublisher;
  api: ReturnType<typeof makeApi>;
  storage: ReturnType<typeof memoryStore>;
} {
  const publisher = new EndpointPublisher({
    info: INFO,
    api: api as unknown as EndpointPublisherOptions['api'],
    storage,
    machineId: async () => MACHINE,
    retryBaseMs: 0,
    ...overrides,
  });
  return { publisher, api, storage };
}

function connect(publisher: EndpointPublisher, key = 'account-1'): void {
  publisher.configure({
    key,
    serverUrl: SERVER,
    getToken: async () => `token-${key}`,
  });
}

describe('设备注册', () => {
  it('登录后立刻注册，全量发送并带上机器标识', async () => {
    const { publisher, api } = makePublisher();
    connect(publisher);
    await publisher.ensureRegistered();

    expect(api.register).toHaveBeenCalledTimes(1);
    const call = api.register.mock.calls[0][0];
    expect(call).toMatchObject({
      serverUrl: SERVER,
      token: 'token-account-1',
      machineId: MACHINE,
      device: INFO,
    });
  });

  it('同账号重复 configure 不重注册（token 刷新会频繁触发）', async () => {
    const { publisher, api } = makePublisher();
    connect(publisher);
    await publisher.ensureRegistered();
    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(1);
  });

  it('换账号后重新注册，并改用新账号的 token', async () => {
    const { publisher, api } = makePublisher();
    connect(publisher);
    await publisher.ensureRegistered();
    connect(publisher, 'account-2');
    await publisher.ensureRegistered();

    expect(api.register).toHaveBeenCalledTimes(2);
    expect(api.register.mock.calls[1][0]).toMatchObject({ token: 'token-account-2' });
  });

  it('退出登录后不再注册；重新登录会再登记一次', async () => {
    const { publisher, api } = makePublisher();
    connect(publisher);
    await publisher.ensureRegistered();
    publisher.configure(null);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(1);

    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(2);
  });

  it('未登录、或平台不支持上报时一次都不发', async () => {
    const guest = makePublisher();
    await guest.publisher.ensureRegistered();
    expect(guest.api.register).not.toHaveBeenCalled();

    const desktop = makePublisher({ info: null });
    connect(desktop.publisher);
    await desktop.publisher.ensureRegistered();
    expect(desktop.publisher.isEnabled()).toBe(false);
    expect(desktop.api.register).not.toHaveBeenCalled();
  });
});

describe('失败处理', () => {
  it('400 不重试：字段错了重发也没用', async () => {
    const api = makeApi();
    api.register.mockRejectedValue(
      new ApiError('invalid_request', 400, '请求参数无效'),
    );
    const { publisher } = makePublisher({}, api);
    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(1);
  });

  it('网络错误重试到上限后进入冷却，冷却期内不再打接口', async () => {
    const api = makeApi();
    api.register.mockRejectedValue(new ApiError('network_error', 0));
    let now = 1_000_000;
    const publisher = new EndpointPublisher({
      info: INFO,
      api: api as unknown as EndpointPublisherOptions['api'],
      storage: memoryStore(),
      machineId: async () => MACHINE,
      retryBaseMs: 0,
      now: () => now,
    });

    connect(publisher);
    await publisher.ensureRegistered();
    // 首次 + 两次退避重试
    expect(api.register).toHaveBeenCalledTimes(3);
    api.register.mockClear();

    // 冷却期内再叫：一次都不发
    now += 1_000;
    await publisher.ensureRegistered();
    expect(api.register).not.toHaveBeenCalled();

    // 冷却结束后允许重来（同样 3 次）
    now += 60_000;
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(3);
  });

  it('429 按 Retry-After 重试', async () => {
    const api = makeApi();
    api.register
      .mockRejectedValueOnce(
        new ApiError('rate_limited', 429, 'slow down', 0),
      )
      .mockResolvedValueOnce({ client_type: 'mobile', status: 'active' });
    const { publisher } = makePublisher({}, api);
    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(2);
  });

  /*
    503 service_unavailable：服务端没提供这个能力，不是这台设备的问题。
    重试只会多两次请求、多两条日志，后果却只有「设备列表里少几个字段」。
  */
  it('503 不重试：服务端暂不可用，再撞也没用', async () => {
    const api = makeApi();
    api.register.mockRejectedValue(
      new ApiError('service_unavailable', 503, '服务暂不可用'),
    );
    const { publisher } = makePublisher({}, api);
    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(1);
  });

  it('503 之后仍会在冷却结束时重来（不是永久放弃）', async () => {
    const api = makeApi();
    api.register.mockRejectedValue(
      new ApiError('service_unavailable', 503, '服务暂不可用'),
    );
    let now = 1_000_000;
    const publisher = new EndpointPublisher({
      info: INFO,
      api: api as unknown as EndpointPublisherOptions['api'],
      storage: memoryStore(),
      machineId: async () => MACHINE,
      retryBaseMs: 0,
      now: () => now,
    });
    connect(publisher);
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(1);

    now += 60_000;
    await publisher.ensureRegistered();
    expect(api.register).toHaveBeenCalledTimes(2);
  });
});
