/**
 * [INPUT]: 依赖 src/lib/contract 与调研文档记录的实测响应样本。
 * [OUTPUT]: 用真实响应形状验证校验逻辑，防止按直觉实现。
 * [POS]: 契约回归；样本全部来自对 115.159.57.250 与 LIFERAY-PC 的真实调用。
 * [PROTOCOL]: 字段形状见 docs/IMPLEMENTATION-NOTES.md 第 3–5 节。
 */

import {
  InvalidTicketError,
  isConnectable,
  isValidUuid,
  messageTime,
  normalizeDevice,
  parseTicket,
  sameDirectoryVersion,
  unwrapReadResult,
  type TicketView,
} from '../src/lib/contract';

/* ---------------- 实测样本：设备目录 ---------------- */

const ONLINE_DEVICE = {
  arch: 'x64',
  capability_summary: {},
  deployment_mode: '',
  display_name: 'LIFERAY-PC',
  engine_health: 'unknown',
  engine_version: 'unknown',
  execution_supported: true,
  last_seen_at: '2026-10-25T15:23:02Z',
  machine_id: '82bd4951-1fee-4689-aed4-6e57de26567a',
  platform: 'windows',
  protocols: { acp: [1], runtime_api: [1] },
  remote_access_state: 'enabled',
  runtime_version: '26.1024.2',
  status: 'online',
};

const REVOKED_DEVICE = {
  ...ONLINE_DEVICE,
  display_name: 'CT1305-PB62',
  machine_id: 'e11f3db5-b08f-4caf-af43-c97a6cd130ce',
  remote_access_state: 'revoked',
  status: 'revoked',
};

const NO_EXECUTION_DEVICE = {
  arch: 'arm64',
  capability_summary: {},
  deployment_mode: '',
  display_name: 'yro3sc83的擎云 HM740',
  engine_health: 'unknown',
  engine_version: null,
  execution_supported: false,
  last_seen_at: null,
  machine_id: 'ec961586-1013-4c27-b0af-7acac24e3210',
  platform: 'ohos',
  protocols: {},
  remote_access_state: 'disabled',
  runtime_version: '26.1024.1',
  status: 'offline',
};

const OFFLINE_BUT_ENABLED = {
  ...ONLINE_DEVICE,
  display_name: 'desktop',
  machine_id: 'fcf9ae76-afaa-457f-8bfa-8c3c9134cff3',
  last_seen_at: '2026-10-19T14:21:06.522044Z',
  status: 'offline',
};

/* ---------------- 实测样本：票据 ---------------- */

const TICKET_SAMPLE = {
  connection_id: 'd0483e1b-557e-4d2d-8d1d-8ad37141ea90',
  machine_id: '82bd4951-1fee-4689-aed4-6e57de26567a',
  http_base:
    'http://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/',
  ticket: 'EXAMPLE_TICKET_doNotUse_0123456789abcd',
  ticket_version: 1,
  expires_at: '2026-10-25T15:38:20.251784Z',
  expires_in: 899,
  server_time: '2026-10-25T15:23:20.252836951Z',
  scopes: ['session:control', 'session:read'],
  protocol: { acp: 1, runtime_api: 1 },
};
const TICKET_MACHINE = TICKET_SAMPLE.machine_id;

/* ------------------------------------------------------------------ */

describe('设备目录归一：真实样本', () => {
  it('在线可执行设备可连接', () => {
    const device = normalizeDevice(ONLINE_DEVICE);
    expect(device.compatible).toBe(true);
    expect(device.executionSupported).toBe(true);
    expect(isConnectable(device)).toBe(true);
  });

  it('离线但已启用的设备不可连接', () => {
    // 实测这台设备 remote_access_state=enabled 但 status=offline
    const device = normalizeDevice(OFFLINE_BUT_ENABLED);
    expect(device.accessState).toBe('enabled');
    expect(device.compatible).toBe(true);
    expect(isConnectable(device)).toBe(false);
  });

  it('撤销态设备不可连接', () => {
    const device = normalizeDevice(REVOKED_DEVICE);
    // 协议仍声明支持 1，但访问状态不允许
    expect(device.compatible).toBe(true);
    expect(device.accessState).toBe('revoked');
    expect(isConnectable(device)).toBe(false);
  });

  it('protocols 为 {} 时不抛错，compatible 为 false', () => {
    const device = normalizeDevice(NO_EXECUTION_DEVICE);
    expect(device.compatible).toBe(false);
    expect(isConnectable(device)).toBe(false);
  });

  it('execution_supported 缺失视为 false', () => {
    const device = normalizeDevice({
      ...ONLINE_DEVICE,
      execution_supported: undefined,
    });
    expect(device.executionSupported).toBe(false);
    expect(isConnectable(device)).toBe(false);
  });

  it('只声明 acp 不声明 runtime_api 时不可连接', () => {
    const device = normalizeDevice({
      ...ONLINE_DEVICE,
      protocols: { acp: [1] },
    });
    expect(device.compatible).toBe(false);
  });

  it('只声明 runtime_api 不声明 acp 时不可连接', () => {
    const device = normalizeDevice({
      ...ONLINE_DEVICE,
      protocols: { runtime_api: [1] },
    });
    expect(device.compatible).toBe(false);
  });

  it('protocols 字段类型异常时不抛错', () => {
    for (const protocols of [null, undefined, 0, 'x', []]) {
      const device = normalizeDevice({ ...ONLINE_DEVICE, protocols });
      expect(device.compatible).toBe(false);
    }
  });

  it('machine_id 归一为小写', () => {
    const device = normalizeDevice({
      ...ONLINE_DEVICE,
      machine_id: '82BD4951-1FEE-4689-AED4-6E57DE26567A',
    });
    expect(device.machineId).toBe('82bd4951-1fee-4689-aed4-6e57de26567a');
  });

  it('last_seen_at 为 null 时保持 null', () => {
    const device = normalizeDevice(NO_EXECUTION_DEVICE);
    expect(device.lastSeenAt).toBeNull();
  });
});

describe('可连接性判定矩阵', () => {
  const base = normalizeDevice(ONLINE_DEVICE);

  it.each([
    ['executionSupported', { executionSupported: false }],
    ['accessState', { accessState: 'disabled' }],
    ['status', { status: 'offline' }],
    ['compatible', { compatible: false }],
  ])('任一条件 %s 不满足即不可连接', (_label, patch) => {
    expect(isConnectable({ ...base, ...patch })).toBe(false);
  });

  it('四条件齐备时可连接', () => {
    expect(isConnectable(base)).toBe(true);
  });
});

describe('设备目录版本比较', () => {
  const VERSION =
    '74d2a4a3c59d1ed32a1c919c5e56e73eca4e91e62ec47b97643caff7a1891592';

  it('实测是 64 位十六进制字符串', () => {
    expect(VERSION).toMatch(/^[0-9a-f]{64}$/);
  });

  it('相同版本视为一致，不同版本不一致', () => {
    expect(sameDirectoryVersion(VERSION, VERSION)).toBe(true);
    expect(
      sameDirectoryVersion(
        VERSION,
        '84d2a4a3c59d1ed32a1c919c5e56e73eca4e91e62ec47b97643caff7a1891592',
      ),
    ).toBe(false);
  });

  it('也接受安全整数，兼容旧服务端', () => {
    expect(sameDirectoryVersion(1, 1)).toBe(true);
    expect(sameDirectoryVersion(0, 0)).toBe(true);
    expect(sameDirectoryVersion(1, 2)).toBe(false);
  });

  it('超出安全整数范围的数字视为不一致', () => {
    expect(sameDirectoryVersion(Number.MAX_SAFE_INTEGER + 1, 1)).toBe(false);
  });

  it('类型不一致不隐式转换', () => {
    expect(sameDirectoryVersion('1', 1)).toBe(false);
    expect(sameDirectoryVersion(null, null)).toBe(false);
    expect(sameDirectoryVersion(undefined, undefined)).toBe(false);
  });
});

describe('票据解析：真实样本', () => {
  it('解析通过，字段对齐', () => {
    const ticket: TicketView = parseTicket(TICKET_SAMPLE, TICKET_MACHINE);
    expect(ticket.connectionId).toBe(TICKET_SAMPLE.connection_id);
    expect(ticket.machineId).toBe(TICKET_MACHINE);
    expect(ticket.httpBase).toBe(TICKET_SAMPLE.http_base);
    expect(ticket.ticket).toBe(TICKET_SAMPLE.ticket);
    expect(ticket.version).toBe(1);
    expect(ticket.scopes).toEqual(['session:control', 'session:read']);
  });

  it('remainingMs 按 expires_in 换算，不依赖 expires_at 精度', () => {
    // 实测 expires_at 有 6 位小数秒，不能正则截断后比较
    const ticket = parseTicket(TICKET_SAMPLE, TICKET_MACHINE);
    expect(ticket.remainingMs).toBe(899_000);
  });

  it('扣除请求耗时', () => {
    expect(parseTicket(TICKET_SAMPLE, TICKET_MACHINE, 3_000).remainingMs).toBe(
      896_000,
    );
  });

  it('耗时到达有效期时拒绝', () => {
    expect(() =>
      parseTicket(TICKET_SAMPLE, TICKET_MACHINE, 899_000),
    ).toThrow(InvalidTicketError);
  });

  it('machine_id 不匹配时拒绝', () => {
    expect(() =>
      parseTicket(TICKET_SAMPLE, '00000000-0000-4000-8000-000000000000'),
    ).toThrow(InvalidTicketError);
  });

  it('http_base 不在目标设备前缀下时拒绝', () => {
    for (const httpBase of [
      'http://evil.example.com/proxy/',
      'http://115.159.57.250/api/v1/endpoints/00000000-0000-4000-8000-000000000000/proxy/',
      'http://115.159.57.250/api/v1/endpoints/',
    ]) {
      expect(() =>
        parseTicket({ ...TICKET_SAMPLE, http_base: httpBase }, TICKET_MACHINE),
      ).toThrow(InvalidTicketError);
    }
  });

  it('http_base 协议必须是 http(s)', () => {
    expect(() =>
      parseTicket(
        { ...TICKET_SAMPLE, http_base: 'file:///tmp/proxy/' },
        TICKET_MACHINE,
      ),
    ).toThrow(InvalidTicketError);
  });

  it('票据过短、过长或含非法字符时拒绝', () => {
    for (const ticket of [
      '',
      'short',
      'a'.repeat(257),
      'has space in it0123456789012345678',
      'has+plus0123456789012345678901234',
    ]) {
      expect(() =>
        parseTicket({ ...TICKET_SAMPLE, ticket }, TICKET_MACHINE),
      ).toThrow(InvalidTicketError);
    }
  });

  it('ticket_version 非法时拒绝', () => {
    for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, '1']) {
      expect(() =>
        parseTicket(
          { ...TICKET_SAMPLE, ticket_version: version },
          TICKET_MACHINE,
        ),
      ).toThrow(InvalidTicketError);
    }
  });

  it('expires_in 非法时拒绝', () => {
    for (const expiresIn of [0, -1, 901, 1.5, '899']) {
      expect(() =>
        parseTicket({ ...TICKET_SAMPLE, expires_in: expiresIn }, TICKET_MACHINE),
      ).toThrow(InvalidTicketError);
    }
  });

  it('缺少 session:read 时拒绝', () => {
    expect(() =>
      parseTicket(
        { ...TICKET_SAMPLE, scopes: ['session:control'] },
        TICKET_MACHINE,
      ),
    ).toThrow(InvalidTicketError);
  });

  it('出现业务权限之外的 scope 时拒绝', () => {
    // device:manage 等设备管理权限不许进入业务票据
    expect(() =>
      parseTicket(
        { ...TICKET_SAMPLE, scopes: ['session:read', 'device:manage'] },
        TICKET_MACHINE,
      ),
    ).toThrow(InvalidTicketError);
  });

  it('scopes 重复时拒绝', () => {
    expect(() =>
      parseTicket(
        { ...TICKET_SAMPLE, scopes: ['session:read', 'session:read'] },
        TICKET_MACHINE,
      ),
    ).toThrow(InvalidTicketError);
  });

  it('scopes 非数组时拒绝', () => {
    expect(() =>
      parseTicket({ ...TICKET_SAMPLE, scopes: 'session:read' }, TICKET_MACHINE),
    ).toThrow(InvalidTicketError);
  });

  it('协议版本不是 1 时拒绝', () => {
    for (const protocol of [
      { acp: 2, runtime_api: 1 },
      { acp: 1, runtime_api: 2 },
      { acp: 1 },
      {},
      undefined,
    ]) {
      expect(() =>
        parseTicket({ ...TICKET_SAMPLE, protocol }, TICKET_MACHINE),
      ).toThrow(InvalidTicketError);
    }
  });

  it('connection_id 不是规范 UUID 时拒绝', () => {
    for (const connectionId of [
      'not-a-uuid',
      'D0483E1B-557E-4D2D-8D1D-8AD37141EA90',
      '',
      undefined,
    ]) {
      expect(() =>
        parseTicket(
          { ...TICKET_SAMPLE, connection_id: connectionId },
          TICKET_MACHINE,
        ),
      ).toThrow(InvalidTicketError);
    }
  });

  it('返回的 scopes 是副本，改动不影响入参', () => {
    const input = { ...TICKET_SAMPLE };
    const ticket = parseTicket(input, TICKET_MACHINE);
    ticket.scopes.push('files:read');
    expect(input.scopes).toEqual(['session:control', 'session:read']);
  });
});

describe('/read/session 响应解包', () => {
  it('解开外层 result（实测形状）', () => {
    const payload = {
      result: { eventSeq: 85, messages: [], session: { id: 'x' } },
    };
    expect(unwrapReadResult(payload)).toEqual({
      eventSeq: 85,
      messages: [],
      session: { id: 'x' },
    });
  });

  it('没有外层时原样返回', () => {
    const payload = { eventSeq: 85, messages: [] };
    expect(unwrapReadResult(payload)).toBe(payload);
  });

  it('错误响应不误判成 result', () => {
    const payload = { error: { code: 'permission_denied' } };
    expect(unwrapReadResult(payload)).toBe(payload);
  });

  it('非对象输入原样返回', () => {
    expect(unwrapReadResult(null)).toBeNull();
    expect(unwrapReadResult('x')).toBe('x');
    expect(unwrapReadResult([1, 2])).toEqual([1, 2]);
  });
});

describe('消息时间戳', () => {
  it('毫秒数字直接使用（实测消息 at 字段）', () => {
    expect(messageTime(1792941261487)).toBe(1792941261487);
  });

  it('ISO 字符串解析为毫秒', () => {
    expect(messageTime('2026-10-25T15:14:21.407Z')).toBe(
      Date.parse('2026-10-25T15:14:21.407Z'),
    );
  });

  it('六位小数秒可解析（实测票据 expires_at 格式）', () => {
    const value = '2026-10-25T15:38:20.251784Z';
    expect(messageTime(value)).toBe(Date.parse(value));
    expect(Number.isNaN(messageTime(value))).toBe(false);
  });

  it('无效值返回 0', () => {
    expect(messageTime(undefined)).toBe(0);
    expect(messageTime(null)).toBe(0);
    expect(messageTime('not-a-date')).toBe(0);
    expect(messageTime(NaN)).toBe(0);
  });
});

describe('UUID 校验', () => {
  it('接受服务端下发的规范值', () => {
    expect(isValidUuid('82bd4951-1fee-4689-aed4-6e57de26567a')).toBe(true);
    expect(isValidUuid('d0483e1b-557e-4d2d-8d1d-8ad37141ea90')).toBe(true);
  });

  it('拒绝大写、长度错误与非字符串', () => {
    expect(isValidUuid('82BD4951-1FEE-4689-AED4-6E57DE26567A')).toBe(false);
    expect(isValidUuid('82bd4951-1fee-4689-aed4-6e57de26567')).toBe(false);
    expect(isValidUuid('')).toBe(false);
    expect(isValidUuid(undefined)).toBe(false);
    expect(isValidUuid(123)).toBe(false);
  });
});
