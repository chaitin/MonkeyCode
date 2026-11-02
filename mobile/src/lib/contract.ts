/**
 * [INPUT]: 依赖实测的服务端响应形状（见 docs/IMPLEMENTATION-NOTES.md）。
 * [OUTPUT]: 提供设备归一、可连接性判定、目录版本比较、票据解析与读取结果解包。
 * [POS]: 控制面响应的校验边界；所有宽松解码都在这里收紧，上层只处理可信数据。
 * [PROTOCOL]: 全部规则有实测依据，与调研文档冲突处以实测为准并在注释中标注。
 */

import { BUSINESS_SCOPES, MAX_TICKET_MS } from '../config';

/** 归一后的设备视图，界面与连接逻辑只使用这一层。 */
export interface RemoteDeviceView {
  machineId: string;
  displayName: string;
  platform: string;
  arch: string;
  deploymentMode: string;
  status: string;
  accessState: string;
  executionSupported: boolean;
  /** acp 与 runtime_api 都声明支持版本 1 */
  compatible: boolean;
  lastSeenAt: string | null;
}

/**
 * 判定能否作为远程执行目标。四个条件必须同时成立：
 * 有执行能力、远程访问已启用、当前在线、协议有交集。
 */
export function isConnectable(device: RemoteDeviceView): boolean {
  return (
    device.executionSupported &&
    device.accessState === 'enabled' &&
    device.status === 'online' &&
    device.compatible
  );
}

/**
 * 归一设备目录条目。
 *
 * 实测差异（相对文档）：
 * - `protocols` 在无执行能力的设备上是 `{}`，`acp` 为 undefined，必须兜底；
 * - `deployment_mode` 可为空串；
 * - `engine_version` 可为 null。
 */
export function normalizeDevice(row: Record<string, unknown>): RemoteDeviceView {
  const protocols = (row.protocols ?? {}) as {
    acp?: unknown;
    runtime_api?: unknown;
  };
  const acp = Array.isArray(protocols.acp) ? protocols.acp : [];
  const runtimeApi = Array.isArray(protocols.runtime_api)
    ? protocols.runtime_api
    : [];
  return {
    machineId: String(row.machine_id ?? '').toLowerCase(),
    displayName: String(row.display_name ?? ''),
    platform: String(row.platform ?? ''),
    arch: String(row.arch ?? ''),
    deploymentMode: String(row.deployment_mode ?? ''),
    status: String(row.status ?? ''),
    accessState: String(row.remote_access_state ?? ''),
    executionSupported: row.execution_supported === true,
    compatible: acp.includes(1) && runtimeApi.includes(1),
    lastSeenAt:
      typeof row.last_seen_at === 'string' ? row.last_seen_at : null,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 规范小写 UUID。 */
export function isValidUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * 设备目录的分页版本必须逐页一致。
 * 实测 `version` 是 64 位十六进制字符串；文档允许安全整数，两者都接受但不隐式转换。
 */
export function sameDirectoryVersion(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (typeof a === 'number' && typeof b === 'number') {
    return (
      Number.isSafeInteger(a) && Number.isSafeInteger(b) && a === b
    );
  }
  return false;
}

/** 解析后的票据；remainingMs 已按请求耗时扣除。 */
export interface TicketView {
  connectionId: string;
  machineId: string;
  httpBase: string;
  ticket: string;
  version: number;
  remainingMs: number;
  scopes: string[];
}

export class InvalidTicketError extends Error {
  constructor() {
    super('invalid_device_ticket');
    this.name = 'InvalidTicketError';
  }
}

/**
 * 校验并归一 `POST /endpoints/{machine_id}/connections` 的响应。
 *
 * 严格程度参照桌面端两层校验（Go `ConnectDevice` + main `DeviceConnections.renew`）：
 * 地址必须钉在目标设备前缀下，版本单调，票据有界，权限有子集与必需项约束。
 *
 * @param elapsedMs 已过去的请求耗时，从 expires_in 中扣除。
 */
export function parseTicket(
  raw: Record<string, unknown>,
  requestedMachineId: string,
  elapsedMs = 0,
): TicketView {
  const fail = (): never => {
    throw new InvalidTicketError();
  };

  const connectionId = raw.connection_id;
  const machineId = raw.machine_id;
  const httpBase = raw.http_base;
  const ticket = raw.ticket;
  const version = raw.ticket_version;
  const expiresIn = raw.expires_in;
  const scopes = raw.scopes;

  if (!isValidUuid(connectionId)) return fail();
  if (machineId !== requestedMachineId) return fail();

  // 服务端下发的地址必须落在目标设备的代理前缀下，防止把票据送到别处
  if (
    typeof httpBase !== 'string' ||
    !httpBase.endsWith(`/api/v1/endpoints/${requestedMachineId}/proxy/`)
  ) {
    return fail();
  }
  if (!/^https?:\/\//.test(httpBase)) return fail();

  if (
    typeof ticket !== 'string' ||
    ticket.length < 32 ||
    ticket.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(ticket)
  ) {
    return fail();
  }

  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    return fail();
  }

  if (
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > MAX_TICKET_MS / 1000
  ) {
    return fail();
  }

  if (!Array.isArray(scopes)) return fail();
  const seen = new Set<string>();
  for (const scope of scopes) {
    if (typeof scope !== 'string') return fail();
    if (!BUSINESS_SCOPES.includes(scope as (typeof BUSINESS_SCOPES)[number])) {
      return fail();
    }
    if (seen.has(scope)) return fail();
    seen.add(scope);
  }
  if (!seen.has('session:read')) return fail();

  const protocol = raw.protocol as
    | { acp?: number; runtime_api?: number }
    | undefined;
  if (protocol?.acp !== 1 || protocol?.runtime_api !== 1) return fail();

  const remainingMs = expiresIn * 1000 - elapsedMs;
  if (remainingMs <= 0) return fail();

  return {
    connectionId: connectionId as string,
    machineId: requestedMachineId,
    httpBase: httpBase as string,
    ticket: ticket as string,
    version,
    remainingMs,
    scopes: [...(scopes as string[])],
  };
}

/**
 * 取出 `/read/session` 的响应体。
 * 实测该接口外层多包一层 `{"result": ...}`，与 ACP 直连的裸结果不同。
 */
export function unwrapReadResult(payload: unknown): unknown {
  if (
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    'result' in payload
  ) {
    return (payload as { result: unknown }).result;
  }
  return payload;
}

/** 消息时间字段：实测是毫秒数字，兼容 ISO 字符串。 */
export function messageTime(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}
