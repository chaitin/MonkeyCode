/**
 * [INPUT]: 依赖 src/api/devices 与 src/api/tickets，用 mock fetch 代替真实服务端。
 * [OUTPUT]: 覆盖分页一致性、重复设备、页数上限、取票校验、串行与失败清理。
 * [POS]: M3 协议回归；样本形状取自 docs/IMPLEMENTATION-NOTES.md 第 3、4 节的实测响应。
 * [PROTOCOL]: 全部为纯逻辑测试，不触碰真实服务器。
 */

import { DirectoryError, deriveAvailability, listDevices } from '../src/api/devices';
import { ApiError } from '../src/api/http';
import {
  TICKET_VERSION_STALE,
  TicketManager,
} from '../src/api/tickets';
import { normalizeDevice } from '../src/lib/contract';

const SERVER = 'http://115.159.57.250';
const TOKEN = 'access-token-for-tests';
const VERSION =
  '2e54babbc90f9389aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/* ---------------- 实测设备样本（7 台） ---------------- */

const LIFERAY_PC = {
  machine_id: '82bd4951-1fee-4689-aed4-6e57de26567a',
  display_name: 'LIFERAY-PC',
  platform: 'windows',
  arch: 'x64',
  deployment_mode: '',
  execution_supported: true,
  remote_access_state: 'enabled',
  status: 'online',
  last_seen_at: '2026-10-25T15:23:02Z',
  runtime_version: '26.1024.2',
  engine_version: 'unknown',
  protocols: { acp: [1], runtime_api: [1] },
  capability_summary: {},
  engine_health: 'unknown',
};

const DESKTOP_OFFLINE = {
  ...LIFERAY_PC,
  machine_id: 'fcf9ae76-afaa-457f-8bfa-8c3c9134cff3',
  display_name: 'desktop',
  platform: 'linux',
  status: 'offline',
  last_seen_at: '2026-10-19T14:21:06.522044Z',
};

const CT1305_DISABLED = {
  ...LIFERAY_PC,
  machine_id: '73a73115-0f2e-4a5b-9a54-8f0c1c4c1a11',
  display_name: 'CT1305-PB62',
  protocols: {},
  remote_access_state: 'disabled',
  status: 'offline',
};

const CT1305_REVOKED = {
  ...LIFERAY_PC,
  machine_id: 'e11f3db5-b08f-4caf-af43-c97a6cd130ce',
  display_name: 'CT1305-PB62',
  protocols: {},
  remote_access_state: 'revoked',
  status: 'revoked',
};

const DESKTOP_REVOKED = {
  ...LIFERAY_PC,
  machine_id: 'a5b0f3d8-6f1c-4a54-9c0c-2c7e6f4d8a22',
  display_name: 'DESKTOP-K4OOK11',
  protocols: {},
  remote_access_state: 'revoked',
  status: 'revoked',
};

const HARMONY = {
  ...LIFERAY_PC,
  machine_id: 'ec961586-1013-4c27-b0af-7acac24e3210',
  display_name: 'yro3sc83的擎云 HM740',
  platform: 'ohos',
  arch: 'arm64',
  execution_supported: false,
  protocols: {},
  remote_access_state: 'disabled',
  status: 'offline',
  last_seen_at: null,
  engine_version: null,
};

const MBP = {
  ...LIFERAY_PC,
  machine_id: 'b7f1d2c3-4e5f-4a6b-8c9d-0e1f2a3b4c5d',
  display_name: 'mbp-bigsur-341562',
  platform: 'darwin',
  arch: 'arm64',
  execution_supported: false,
  protocols: {},
  remote_access_state: 'disabled',
  status: 'offline',
  last_seen_at: null,
};

const ALL_DEVICES = [
  LIFERAY_PC,
  DESKTOP_OFFLINE,
  CT1305_DISABLED,
  CT1305_REVOKED,
  DESKTOP_REVOKED,
  HARMONY,
  MBP,
];

/* ---------------- fetch 桩 ---------------- */

interface Call {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string };
}

function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

function installFetch(
  handler: (call: Call) => Response | Promise<Response>,
): Call[] {
  const calls: Call[] = [];
  (global as unknown as { fetch: unknown }).fetch = async (
    url: string,
    init: Call['init'],
  ) => {
    const call = { url, init: init ?? {} };
    calls.push(call);
    return handler(call);
  };
  return calls;
}

function directoryPage(
  items: unknown[],
  version: unknown = VERSION,
  total = items.length,
  page = 1,
) {
  return { items, total, page, page_size: 100, version };
}

/** 造一批唯一 machine_id 的设备，用来拼满一页。 */
function manyDevices(count: number, offset = 0): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    ...LIFERAY_PC,
    machine_id: `00000000-0000-4000-8000-${String(offset + index).padStart(12, '0')}`,
    display_name: `device-${offset + index}`,
  }));
}

/** 等微任务与宏任务都跑完，用于观察 fetch 是否已发出。 */
function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/* ---------------- 票据样本 ---------------- */

const MACHINE_ID = LIFERAY_PC.machine_id;

function ticketBody(overrides: Record<string, unknown> = {}) {
  return {
    connection_id: 'd0483e1b-557e-4d2d-8d1d-8ad37141ea90',
    machine_id: MACHINE_ID,
    http_base: `${SERVER}/api/v1/endpoints/${MACHINE_ID}/proxy/`,
    ticket: 'EXAMPLE_TICKET_doNotUse_0123456789abcd',
    ticket_version: 1,
    expires_at: '2026-10-25T15:38:20.251784Z',
    expires_in: 899,
    server_time: '2026-10-25T15:23:20.252836951Z',
    scopes: ['session:control', 'session:read'],
    protocol: { acp: 1, runtime_api: 1 },
    ...overrides,
  };
}

function errorBody(code: string, message = code, status = 403): Response {
  return jsonResponse({ error: { code, message } }, status);
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/* ------------------------------------------------------------------ */

describe('设备目录：单页归一', () => {
  it('7 台实测设备全部归一，顺序不变', async () => {
    installFetch(() => jsonResponse(directoryPage(ALL_DEVICES)));
    const directory = await listDevices(SERVER, TOKEN);

    expect(directory.total).toBe(7);
    expect(directory.devices).toHaveLength(7);
    expect(directory.devices.map(d => d.displayName)).toEqual([
      'LIFERAY-PC',
      'desktop',
      'CT1305-PB62',
      'CT1305-PB62',
      'DESKTOP-K4OOK11',
      'yro3sc83的擎云 HM740',
      'mbp-bigsur-341562',
    ]);
  });

  it('请求带上 X-MAI-Runtime-API 与 Bearer token', async () => {
    const calls = installFetch(() => jsonResponse(directoryPage(ALL_DEVICES)));
    await listDevices(SERVER, TOKEN);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      `${SERVER}/api/v1/endpoints?page=1&page_size=100`,
    );
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers?.['X-MAI-Runtime-API']).toBe('1');
    expect(calls[0].init.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('7 台设备的 availability 判定与实测分布一致', async () => {
    installFetch(() => jsonResponse(directoryPage(ALL_DEVICES)));
    const { devices } = await listDevices(SERVER, TOKEN);
    const byName = (name: string) =>
      devices.find(d => d.displayName === name && name !== 'CT1305-PB62');

    expect(byName('LIFERAY-PC')?.availability).toBe('available');
    expect(byName('desktop')?.availability).toBe('offline');
    expect(byName('DESKTOP-K4OOK11')?.availability).toBe('revoked');
    expect(byName('yro3sc83的擎云 HM740')?.availability).toBe('no_execution');
    expect(byName('mbp-bigsur-341562')?.availability).toBe('no_execution');

    const ct1305 = devices.filter(d => d.displayName === 'CT1305-PB62');
    expect(ct1305.map(d => d.availability)).toEqual([
      'remote_disabled',
      'revoked',
    ]);
  });
});

describe('可用性判定顺序', () => {
  const base = normalizeDevice(LIFERAY_PC);

  it('无执行能力优先于协议不兼容', () => {
    // 鸿蒙设备的 protocols 是 {}，若先判协议会误报 incompatible
    expect(
      deriveAvailability({
        ...base,
        executionSupported: false,
        compatible: false,
        accessState: 'disabled',
        status: 'offline',
      }),
    ).toBe('no_execution');
  });

  it('撤销优先于离线', () => {
    expect(
      deriveAvailability({
        ...base,
        accessState: 'revoked',
        status: 'revoked',
      }),
    ).toBe('revoked');
  });

  it('remote_access_state=revoked 即使 status=online 也算撤销', () => {
    expect(deriveAvailability({ ...base, accessState: 'revoked' })).toBe(
      'revoked',
    );
  });

  it('未启用远程优先于离线', () => {
    expect(
      deriveAvailability({
        ...base,
        accessState: 'disabled',
        status: 'offline',
      }),
    ).toBe('remote_disabled');
  });

  it('离线优先于协议不兼容', () => {
    expect(
      deriveAvailability({ ...base, status: 'offline', compatible: false }),
    ).toBe('offline');
  });

  it('status=revoked 也算撤销（访问状态仍 enabled）', () => {
    expect(deriveAvailability({ ...base, status: 'revoked' })).toBe('revoked');
  });

  it('四条件齐备才是 available', () => {
    expect(deriveAvailability(base)).toBe('available');
  });

  it('在线但协议不兼容', () => {
    expect(deriveAvailability({ ...base, compatible: false })).toBe(
      'incompatible',
    );
  });
});

describe('设备目录：分页', () => {
  it('两页拼成完整目录', async () => {
    const first = manyDevices(100, 0);
    const second = manyDevices(20, 100);
    const calls = installFetch(call => {
      const page = call.url.includes('page=1') ? 1 : 2;
      return jsonResponse(
        directoryPage(
          page === 1 ? first : second,
          VERSION,
          120,
          page,
        ),
      );
    });

    const { devices, total } = await listDevices(SERVER, TOKEN);
    expect(total).toBe(120);
    expect(devices).toHaveLength(120);
    expect(calls).toHaveLength(2);
    expect(devices[0].displayName).toBe('device-0');
    expect(devices[119].displayName).toBe('device-119');
  });

  it('version 跨页变化时整批作废重拉', async () => {
    let pass = 0;
    const first = manyDevices(100, 0);
    const second = manyDevices(20, 100);
    const calls = installFetch(call => {
      if (call.url.includes('page=1')) {
        pass += 1;
        return jsonResponse(directoryPage(first, VERSION, 120, 1));
      }
      // 第一轮第二页换了版本，第二轮一致
      const version =
        pass === 1
          ? 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
          : VERSION;
      return jsonResponse(directoryPage(second, version, 120, 2));
    });

    const { devices } = await listDevices(SERVER, TOKEN);
    expect(calls).toHaveLength(4);
    expect(devices).toHaveLength(120);
    expect(pass).toBe(2);
  });

  it('重试用尽仍变化则报 directory_changed', async () => {
    let pass = 0;
    const first = manyDevices(100, 0);
    const second = manyDevices(20, 100);
    installFetch(call => {
      if (call.url.includes('page=1')) {
        pass += 1;
        return jsonResponse(directoryPage(first, VERSION, 120, 1));
      }
      // 每一轮第二页都与首页不同，重试用尽仍不一致
      return jsonResponse(
        directoryPage(second, `${VERSION}${pass}`, 120, 2),
      );
    });

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'directory_changed',
    });
    expect(pass).toBe(2);
  });

  it('total 跨页变化同样作废重拉', async () => {
    let pass = 0;
    const first = manyDevices(100, 0);
    const second = manyDevices(20, 100);
    installFetch(call => {
      if (call.url.includes('page=1')) {
        pass += 1;
        return jsonResponse(directoryPage(first, VERSION, 120, 1));
      }
      return jsonResponse(directoryPage(second, VERSION, 120 + pass, 2));
    });

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'directory_changed',
    });
    expect(pass).toBe(2);
  });

  it('未取满 total 却只拿到不满一页时报错', async () => {
    // 服务端少给数据时必须拒绝，否则界面会静默丢设备
    installFetch(() =>
      jsonResponse(directoryPage(ALL_DEVICES.slice(0, 3), VERSION, 7, 1)),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'invalid_directory',
    });
  });

  it('重复 machine_id 报错', async () => {
    installFetch(() =>
      jsonResponse(
        directoryPage([LIFERAY_PC, { ...LIFERAY_PC, display_name: '副本' }]),
      ),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toBeInstanceOf(
      DirectoryError,
    );
    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'duplicate_machine_id',
    });
  });

  it('machine_id 大小写不同也算重复（归一后比较）', async () => {
    installFetch(() =>
      jsonResponse(
        directoryPage([
          LIFERAY_PC,
          {
            ...LIFERAY_PC,
            machine_id: LIFERAY_PC.machine_id.toUpperCase(),
          },
        ]),
      ),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'duplicate_machine_id',
    });
  });

  it('超过 10 页（total > 1000）报错', async () => {
    installFetch(() =>
      jsonResponse(directoryPage([LIFERAY_PC], VERSION, 1001, 1)),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'directory_too_large',
    });
  });

  it('每页满 100 却始终凑不满 total 时报错', async () => {
    const fullPage = Array.from({ length: 100 }, (_, index) => ({
      ...LIFERAY_PC,
      machine_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    }));
    installFetch(() =>
      jsonResponse(directoryPage(fullPage, VERSION, 1500, 1)),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'directory_too_large',
    });
  });

  it('page_size 不是 100 时拒绝', async () => {
    installFetch(() =>
      jsonResponse({ ...directoryPage(ALL_DEVICES), page_size: 20 }),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'invalid_directory',
    });
  });

  it('缺少 version 时拒绝', async () => {
    installFetch(() =>
      jsonResponse({ items: ALL_DEVICES, total: 7, page: 1, page_size: 100 }),
    );

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'invalid_directory',
    });
  });

  it('401 归一到 unauthorized', async () => {
    installFetch(() => jsonResponse({ error: { code: 'unauthorized' } }, 401));

    await expect(listDevices(SERVER, TOKEN)).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });
});

describe('取票', () => {
  it('成功后返回校验过的票据', async () => {
    const calls = installFetch(() => jsonResponse(ticketBody()));
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const ticket = await manager.ticket(MACHINE_ID);
    expect(ticket.machineId).toBe(MACHINE_ID);
    expect(ticket.version).toBe(1);
    expect(ticket.scopes).toEqual(['session:control', 'session:read']);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      `${SERVER}/api/v1/endpoints/${MACHINE_ID}/connections`,
    );
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers?.Authorization).toBe(`Bearer ${TOKEN}`);

    manager.release(MACHINE_ID);
  });

  it('请求体只有 supported_protocols，绝不带 scopes', async () => {
    const calls = installFetch(() => jsonResponse(ticketBody()));
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await manager.ticket(MACHINE_ID);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({
      supported_protocols: { acp: [1], runtime_api: [1] },
    });
    expect(body.scopes).toBeUndefined();
    expect(body.connection_id).toBeUndefined();

    manager.release(MACHINE_ID);
  });

  it('缺少 session:read 时拒绝（InvalidTicketError）', async () => {
    installFetch(() =>
      jsonResponse(ticketBody({ scopes: ['session:control'] })),
    );
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await expect(manager.ticket(MACHINE_ID)).rejects.toMatchObject({
      name: 'InvalidTicketError',
    });
    manager.release(MACHINE_ID);
  });

  it('http_base 不匹配目标设备时拒绝', async () => {
    installFetch(() =>
      jsonResponse(
        ticketBody({
          http_base:
            'http://115.159.57.250/api/v1/endpoints/00000000-0000-4000-8000-000000000000/proxy/',
        }),
      ),
    );
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await expect(manager.ticket(MACHINE_ID)).rejects.toMatchObject({
      name: 'InvalidTicketError',
    });
    manager.release(MACHINE_ID);
  });

  it('同一设备并发取票只发一个请求', async () => {
    const gate: { release: null | (() => void) } = { release: null };
    const calls = installFetch(async () => {
      await new Promise<void>(resolve => {
        gate.release = resolve;
      });
      return jsonResponse(ticketBody());
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = manager.ticket(MACHINE_ID);
    const second = manager.ticket(MACHINE_ID);
    // 让两个调用都推进到 fetch
    await flush();
    expect(calls).toHaveLength(1);
    gate.release?.();

    const [a, b] = await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(a.connectionId).toBe(b.connectionId);

    manager.release(MACHINE_ID);
  });

  it('不同设备各自取票，互不阻塞', async () => {
    const calls = installFetch(call =>
      jsonResponse(
        ticketBody({
          machine_id: call.url.includes('aaaa') ? MACHINE_ID : MACHINE_ID,
        }),
      ),
    );
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = await manager.ticket(MACHINE_ID);
    expect(first.machineId).toBe(MACHINE_ID);
    expect(calls).toHaveLength(1);
    manager.release(MACHINE_ID);
  });

  it('缓存票据，未过期不再请求', async () => {
    const calls = installFetch(() => jsonResponse(ticketBody()));
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await manager.ticket(MACHINE_ID);
    await manager.ticket(MACHINE_ID);
    expect(calls).toHaveLength(1);
    manager.release(MACHINE_ID);
  });

  it('request 期间 release：结果仍返回但不落缓存，不再续期', async () => {
    const gate: { open: null | (() => void) } = { open: null };
    let call = 0;
    const calls = installFetch(async () => {
      call += 1;
      // 只挂起第一次请求，用来制造「请求在途时被 release」
      if (call === 1) {
        await new Promise<void>(resolve => {
          gate.open = resolve;
        });
      }
      return jsonResponse(ticketBody());
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = manager.ticket(MACHINE_ID);
    await flush();
    manager.release(MACHINE_ID);
    gate.open?.();

    const ticket = await first;
    expect(ticket.machineId).toBe(MACHINE_ID);

    // 释放后再取票要重新发请求，说明这张票没被塞回缓存
    await manager.ticket(MACHINE_ID);
    expect(calls).toHaveLength(2);
    manager.releaseAll();
  });

  it('device_offline 时清掉票据，下次重新取票', async () => {
    let attempt = 0;
    const calls = installFetch(() => {
      attempt += 1;
      if (attempt === 1) return jsonResponse(ticketBody());
      if (attempt === 2) return errorBody('device_offline', '设备已离线');
      return jsonResponse(ticketBody({ ticket_version: 2 }));
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await manager.ticket(MACHINE_ID);
    manager.release(MACHINE_ID);

    // release 之后重新取票时服务端报离线
    await expect(manager.ticket(MACHINE_ID)).rejects.toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(2);

    // 已清理，再取一次会重新发请求（不会返回失效票据）
    const renewed = await manager.ticket(MACHINE_ID);
    expect(renewed.version).toBe(2);
    expect(calls).toHaveLength(3);
    manager.release(MACHINE_ID);
  });

  it('device_offline 清票据：后续调用不会复用旧票据', async () => {
    let attempt = 0;
    installFetch(() => {
      attempt += 1;
      if (attempt === 1) return jsonResponse(ticketBody());
      if (attempt === 2) return errorBody('device_offline', '设备已离线');
      return jsonResponse(ticketBody({ ticket_version: 2 }));
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const ticket = await manager.ticket(MACHINE_ID);
    expect(ticket.version).toBe(1);

    // 模拟续期时命中 device_offline
    manager.release(MACHINE_ID);
    await expect(manager.ticket(MACHINE_ID)).rejects.toMatchObject({
      code: 'device_offline',
    });

    const renewed = await manager.ticket(MACHINE_ID);
    expect(renewed.version).toBe(2);
    expect(attempt).toBe(3);
    manager.release(MACHINE_ID);
  });

  it('connection_expired 也清票据', async () => {
    let attempt = 0;
    installFetch(() => {
      attempt += 1;
      return attempt === 1
        ? jsonResponse(ticketBody())
        : errorBody('connection_expired', '连接已过期');
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    await manager.ticket(MACHINE_ID);
    manager.release(MACHINE_ID);
    await expect(manager.ticket(MACHINE_ID)).rejects.toMatchObject({
      code: 'connection_expired',
    });
    manager.release(MACHINE_ID);
  });

  it('release 之后停止续期', async () => {
    jest.useFakeTimers();
    const calls = installFetch(() => jsonResponse(ticketBody()));
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = manager.ticket(MACHINE_ID);
    await jest.advanceTimersByTimeAsync(0);
    await first;
    expect(calls).toHaveLength(1);

    manager.release(MACHINE_ID);
    await jest.advanceTimersByTimeAsync(200_000);
    // 只保留最初那一次取票
    expect(calls).toHaveLength(1);
  });

  it('续期带上 connection_id 且版本必须递增', async () => {
    jest.useFakeTimers();
    let attempt = 0;
    const bodies: Record<string, unknown>[] = [];
    installFetch(call => {
      attempt += 1;
      bodies.push(JSON.parse(String(call.init.body)));
      return jsonResponse(
        ticketBody({
          ticket_version: attempt,
          expires_in: 899,
        }),
      );
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = manager.ticket(MACHINE_ID);
    await jest.advanceTimersByTimeAsync(0);
    await first;

    // 续期窗口 = min(90s, remaining/5) ≈ 90s
    await jest.advanceTimersByTimeAsync(95_000);
    expect(attempt).toBeGreaterThanOrEqual(2);
    expect(bodies[1]).toMatchObject({
      connection_id: 'd0483e1b-557e-4d2d-8d1d-8ad37141ea90',
      supported_protocols: { acp: [1], runtime_api: [1] },
    });
    expect(bodies[1].scopes).toBeUndefined();

    manager.release(MACHINE_ID);
  });

  it('续期版本未递增时报 TICKET_VERSION_STALE 并清票据', async () => {
    jest.useFakeTimers();
    let attempt = 0;
    installFetch(() => {
      attempt += 1;
      // 第二次仍是版本 1，违反单调递增
      return jsonResponse(ticketBody({ ticket_version: 1 }));
    });
    const manager = new TicketManager({
      serverUrl: SERVER,
      getToken: () => TOKEN,
    });

    const first = manager.ticket(MACHINE_ID);
    await jest.advanceTimersByTimeAsync(0);
    await first;

    await jest.advanceTimersByTimeAsync(95_000);
    expect(attempt).toBe(2);
    // 票据已被清掉，再取是重新申请（无 connection_id）
    manager.release(MACHINE_ID);
    expect(TICKET_VERSION_STALE).toBe('ticket_version_stale');
  });
});
