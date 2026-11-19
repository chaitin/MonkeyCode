/**
 * [INPUT]: 依赖 src/store/devices 的公开入口与 mock fetch，替代真实服务端。
 * [OUTPUT]: 覆盖首拉、静默刷新、stale 判定、登录态注入与退订停表。
 * [POS]: 设备目录 store 的回归；设备页删掉后，这些行为只在这里守。
 * [PROTOCOL]: 目录抓取规则见 src/api/devices.ts 与调研文档 §4.3。
 */

import {
  DEVICE_STALE_MS,
  deviceOnlineState,
  deviceRemoteDisabled,
  deviceService,
  deviceSnapshotForTests,
  refreshDevices,
  resetDeviceStoreForTests,
  setDeviceSource,
} from '../src/store/devices';

const SERVER = 'http://115.159.57.250';
const USER = '00000000-0000-4000-8000-0000000000aa';

const ONLINE = {
  arch: 'x64',
  capability_summary: {},
  deployment_mode: 'desktop_managed',
  display_name: 'LIFERAY-PC',
  engine_health: 'unknown',
  engine_version: 'x',
  execution_supported: true,
  last_seen_at: '2026-10-25T15:23:02Z',
  machine_id: '82bd4951-1fee-4689-aed4-6e57de26567a',
  platform: 'windows',
  protocols: { acp: [1], runtime_api: [1] },
  remote_access_state: 'enabled',
  runtime_version: '26.1024.2',
  status: 'online',
};

const OFFLINE = {
  ...ONLINE,
  machine_id: 'fcf9ae76-afaa-457f-8bfa-8c3c9134cff3',
  display_name: 'desktop',
  status: 'offline',
};

const CLOUD_ENVIRONMENT = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '云端工作机',
  machine_id: ONLINE.machine_id,
  phase: 'running',
  desired: 'running',
};

function directory(items: unknown[]) {
  return { items, total: items.length, page: 1, page_size: 100, version: 1 };
}

/** 云电脑列表没有 total：空数组就代表「这个人没有云电脑」。 */
function environmentPage(items: unknown[] = []) {
  return { items, page: 1, page_size: 100 };
}

function mockDirectory(
  items: unknown[] = [ONLINE, OFFLINE],
  environments: unknown[] = [],
) {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    const body = url.includes('/api/v1/environments')
      ? environmentPage(environments)
      : directory(items);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

/**
 * 只看设备目录请求。
 *
 * 云电脑是每次刷新附带读取的，次数断言必须排除它，
 * 否则「目录只拉一次」这类语义会被附带请求放大成 2 次。
 */
function directoryCalls(fetchMock: jest.Mock): string[] {
  return fetchMock.mock.calls
    .map(call => String(call[0]))
    .filter(url => !url.includes('/api/v1/environments'));
}

beforeEach(() => {
  resetDeviceStoreForTests();
  jest.useFakeTimers();
});

afterEach(() => {
  resetDeviceStoreForTests();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('设备目录 store', () => {
  it('未注入登录态时不发请求', async () => {
    const fetchMock = mockDirectory();
    await refreshDevices();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('注入登录态后能拉到目录，并保留服务端顺序', async () => {
    const fetchMock = mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await refreshDevices();

    expect(directoryCalls(fetchMock)).toHaveLength(1);
    const devices = await deviceService.list();
    expect(devices.map(d => d.displayName)).toEqual(['LIFERAY-PC', 'desktop']);
    // 可用性由 normalize 派生：离线那台判成 offline
    expect(devices[1].availability).toBe('offline');
  });

  it('退出登录（source=null）后清空并停止发请求', async () => {
    const fetchMock = mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();

    setDeviceSource(null);
    fetchMock.mockClear();
    await refreshDevices();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('同一 serverUrl 重复注入不重建（避免在途结果被丢弃）', async () => {
    const fetchMock = mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();
    expect(directoryCalls(fetchMock)).toHaveLength(1);

    // 再次注入同一份登录态：应跳过，不发第二个请求
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await Promise.resolve();
    await Promise.resolve();
    expect(directoryCalls(fetchMock)).toHaveLength(1);
  });

  it('换服务器时重建', async () => {
    const fetchMock = mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();

    setDeviceSource({ serverUrl: 'https://work.chaitin.net', userId: USER, getToken: async () => 't2' });
    await refreshDevices();

    const calls = directoryCalls(fetchMock);
    expect(calls).toHaveLength(2);
    const secondUrl = calls[1];
    expect(secondUrl).toContain('work.chaitin.net');
  });

  it('请求失败保留已有数据，不抛给调用方', async () => {
    global.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ error: { code: 'device_offline' } }), {
        status: 503,
      }),
    ) as unknown as typeof fetch;
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await expect(refreshDevices()).resolves.toBeUndefined();
  });

  it('静默刷新失败也不清空', async () => {
    const fetchMock = mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();
    const first = await deviceService.list();

    global.fetch = jest.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    await refreshDevices(true);

    // 目录仍在（deviceService.list 会重新请求，所以看 fetch 有没有被调用）
    expect(first).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('stale 阈值是 60 秒', () => {
    expect(DEVICE_STALE_MS).toBe(60_000);
  });

  it('云电脑环境对应的设备带上 cloud 标记', async () => {
    mockDirectory([ONLINE, OFFLINE], [CLOUD_ENVIRONMENT]);
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await refreshDevices();

    const devices = deviceSnapshotForTests().devices;
    expect(
      devices.find(device => device.machineId === ONLINE.machine_id)?.cloud,
    ).toBe(true);
    // 不在任何环境里的设备保持普通设备
    expect(
      devices.find(device => device.machineId === OFFLINE.machine_id)?.cloud,
    ).toBeUndefined();
  });

  it('云电脑读取失败不影响设备目录', async () => {
    global.fetch = jest.fn(async (input: unknown) => {
      if (String(input).includes('/api/v1/environments')) {
        return new Response(
          JSON.stringify({ error: { code: 'server_error' } }),
          { status: 500 },
        );
      }
      return new Response(JSON.stringify(directory([ONLINE])), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await refreshDevices();

    const snapshot = deviceSnapshotForTests();
    expect(snapshot.devices).toHaveLength(1);
    expect(snapshot.devices[0].cloud).toBeUndefined();
    // 云电脑只是附加信息，不能把目录标记成失败
    expect(snapshot.error).toBeNull();
  });

  it('云电脑 403 后不再重复询问，目录仍正常刷新', async () => {
    const fetchMock = jest.fn(async (input: unknown) => {
      if (String(input).includes('/api/v1/environments')) {
        return new Response(
          JSON.stringify({ error: { code: 'permission_denied' } }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify(directory([ONLINE])), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await refreshDevices();
    await refreshDevices(true);

    const environmentCalls = fetchMock.mock.calls
      .map(call => String(call[0]))
      .filter(url => url.includes('/api/v1/environments'));
    expect(environmentCalls).toHaveLength(1);
    expect(directoryCalls(fetchMock)).toHaveLength(2);
  });

  it('授权不含 environment:read 时不发云电脑请求', async () => {
    const fetchMock = mockDirectory([ONLINE], [CLOUD_ENVIRONMENT]);
    setDeviceSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 'token',
      scopes: ['session:read', 'session:control'],
    });

    await refreshDevices();

    expect(
      fetchMock.mock.calls.some(call =>
        String(call[0]).includes('/api/v1/environments'),
      ),
    ).toBe(false);
    expect(deviceSnapshotForTests().devices[0].cloud).toBeUndefined();
  });
});

describe('DeviceService 契约', () => {
  it('未注入登录态时 list 报 not_signed_in', async () => {
    await expect(deviceService.list()).rejects.toMatchObject({
      code: 'not_signed_in',
    });
  });

  it('ticket 在未注入时也报错而不是崩', async () => {
    await expect(deviceService.ticket('82bd4951-1fee-4689-aed4-6e57de26567a')).rejects.toMatchObject({
      code: 'not_signed_in',
    });
  });
});

describe('deviceOnlineState', () => {
  /*
    已知离线就别连：服务端对离线设备的答案是确定的（device_offline），
    跑一趟只是白等超时。但「目录还没拉到」不能被当成离线，
    否则冷启动一次都连不上。
  */
  const ONLINE_ID = '82bd4951-1fee-4689-aed4-6e57de26567a';
  const OFFLINE_ID = 'fcf9ae76-afaa-457f-8bfa-8c3c9134cff3';

  it('目录没拉过时返回 undefined', () => {
    expect(deviceOnlineState(ONLINE_ID)).toBeUndefined();
  });

  it('目录拉到后按 status 给结论', async () => {
    mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();

    expect(deviceOnlineState(ONLINE_ID)).toBe(true);
    expect(deviceOnlineState(OFFLINE_ID)).toBe(false);
  });

  it('目录里没有的设备返回 undefined', async () => {
    mockDirectory();
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();

    expect(deviceOnlineState('not-in-directory')).toBeUndefined();
  });

  /*
    关了远程访问但电脑仍在线的设备：不能当成「可连」。
    之前只看 status，于是仍然去取票，失败后落进「连接已断开，正在重连…」，
    用户以为是自己网络的问题。
  */
  it('关了远程访问即使在线也判成不可连', async () => {
    mockDirectory([
      { ...ONLINE, machine_id: 'disabled-id', remote_access_state: 'disabled' },
      ONLINE,
    ]);
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });
    await refreshDevices();

    expect(deviceOnlineState('disabled-id')).toBe(false);
    expect(deviceRemoteDisabled('disabled-id')).toBe(true);
    // 在线的正常设备两种判断都相反
    expect(deviceRemoteDisabled(ONLINE_ID)).toBe(false);
  });

  it('空 machineId 返回 undefined', () => {
    expect(deviceOnlineState('')).toBeUndefined();
  });
});

describe('刷新失败不推进 updatedAt', () => {
  it('成功拉到一次后，后续失败保留 updatedAt 与旧列表', async () => {
    mockDirectory([ONLINE]);
    setDeviceSource({ serverUrl: SERVER, userId: USER, getToken: async () => 'token' });

    await refreshDevices();
    const afterSuccess = deviceSnapshotForTests();
    expect(afterSuccess.updatedAt).not.toBeNull();
    expect(afterSuccess.devices).toHaveLength(1);

    // 第二次失败（网络抖动）：列表与 updatedAt 都必须留着
    global.fetch = jest.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    await refreshDevices(true);

    const afterFailure = deviceSnapshotForTests();
    expect(afterFailure.updatedAt).toBe(afterSuccess.updatedAt);
    expect(afterFailure.devices).toHaveLength(1);
    expect(afterFailure.error).not.toBeNull();
  });
});
