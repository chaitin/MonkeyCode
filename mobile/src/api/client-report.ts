/**
 * [INPUT]: 依赖 src/api/http 的 requestJson 与 src/lib/client-info 的客户端描述。
 * [OUTPUT]: 提供设备注册接口（PUT /api/v1/endpoints/{machine}）与其请求形状、长度归一。
 * [POS]: 客户端信息上报的协议层；只做字段归一与请求发送，不做重试与编排。
 * [PROTOCOL]: 端点与校验规则见 docs/IMPLEMENTATION-NOTES.md 第 10 节。
 *
 * 只做设备注册。会话快照（PUT /api/v1/sessions/{id}）与轮次
 * （POST /api/v1/sessions/{id}/turns）不上报，服务端也还不允许：
 * `monkeyai-mobile` 不能申请 session:report（internal/identity/principal.go:77），
 * 且手机看到的会话 device_id 属于电脑，报上去会 409 not_host。
 * 将来要接时，先读文档里那两条接口的真实 schema 再动手。
 */

import { utf8 } from '../lib/encoding';
import type { MobileClientInfo, MobilePlatform } from '../lib/client-info';
import { joinUrl, requestJson } from './http';
import { t } from '../i18n';

/** 设备注册请求体上限。 */
export const REGISTRATION_BODY_LIMIT = 4096;

/** 设备注册请求体。每次 PUT 都必须全量发送：漏字段会把库里已有的值覆盖成 NULL。 */
export interface EndpointRegistration {
  device_name: string;
  platform: MobilePlatform;
  os_version: string;
  arch: string;
  client_version: string;
  client_type: 'mobile';
  client_name: string;
  channel?: string;
  locale?: string;
  system_locale?: string;
  timezone?: string;
  runtime_version: string;
  engine_version: string;
}

/** 注册响应里我们真正用得到的字段；其余原样忽略。 */
export interface RegisteredEndpoint {
  machine_id?: string;
  client_type?: string;
  status?: string;
  online?: boolean;
}

/**
 * 按 UTF-8 字节截断，且不劈开半个字符。
 *
 * 服务端的「长度不超过 N」在 Go 里按字节算；中文一个字 3 字节，
 * 按码点截 128 个仍可能超限。这里取更严的一侧，两种算法都不会越界。
 */
function clip(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  let out = '';
  let bytes = 0;
  for (const ch of trimmed) {
    const size = utf8(ch).length;
    if (bytes + size > max) break;
    out += ch;
    bytes += size;
  }
  return out || undefined;
}

/**
 * 客户端描述 → 注册请求体。
 *
 * device_name / os_version / arch 是服务端的必填项
 * （internal/endpoint/register.go 的 text() 校验会拒空串），
 * 所以这三项缺失时补一个非空占位而不是省略 —— 省略会让整次注册 400。
 */
export function toRegistration(info: MobileClientInfo): EndpointRegistration {
  const registration: EndpointRegistration = {
    device_name: clip(info.device_name, 128) ?? 'Mobile Device',
    platform: info.platform,
    os_version: clip(info.os_version, 64) ?? 'unknown',
    arch: clip(info.arch, 32) ?? 'unknown',
    client_version: clip(info.client_version, 64) ?? 'unknown',
    client_type: 'mobile',
    client_name: clip(info.client_name, 128) ?? 'MonkeyAI Mobile',
    runtime_version: clip(info.runtime_version, 64) ?? '-',
    engine_version: clip(info.engine_version, 64) ?? '-',
  };

  // 可选字段没有就整条不出现：服务端对未知字段返回 400，空串也没有意义
  const optional: Record<string, string | undefined> = {
    channel: clip(info.channel, 64),
    locale: clip(info.locale, 64),
    system_locale: clip(info.system_locale, 64),
    timezone: clip(info.timezone, 64),
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) {
      (registration as unknown as Record<string, string>)[key] = value;
    }
  }
  return registration;
}

/** 请求体按字节计量；超限在本地就拒，不发一次必然 400 的请求。 */
export function assertRegistrationSize(body: unknown): void {
  const size = utf8(JSON.stringify(body)).length;
  if (size > REGISTRATION_BODY_LIMIT) {
    throw new Error(
      t('vx.badDeviceRegisterBody', {
          size,
          limit: REGISTRATION_BODY_LIMIT,
        }),
    );
  }
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface RegisterEndpointOptions {
  serverUrl: string;
  token: string;
  /** App 自己生成的、安装级稳定的 UUID */
  machineId: string;
  device: MobileClientInfo;
  signal?: AbortSignal;
}

/**
 * 注册设备。这是 client_type=mobile 唯一的写入入口。
 *
 * 必须全量发送：服务端 ON CONFLICT 会把缺失字段写成 NULL，
 * 少一个 client_type 设备就会显示成 unknown。
 */
export async function registerEndpoint(
  options: RegisterEndpointOptions,
): Promise<RegisteredEndpoint> {
  const body = toRegistration(options.device);
  assertRegistrationSize(body);
  const payload = await requestJson<unknown>(
    joinUrl(
      options.serverUrl,
      `/api/v1/endpoints/${encodeURIComponent(options.machineId)}`,
    ),
    {
      method: 'PUT',
      token: options.token,
      body,
      noRedirect: true,
      signal: options.signal,
      /*
        设备注册是旁路能力：服务端没提供这个接口时（503 service_unavailable）
        对用户没有任何后果，只在「设备列表里少几个字段」。
        这类响应不该打在 warn 里——终端 Console 会把它显示成一次故障。
      */
      quietFailure: true,
    },
    'endpoint-register',
  );
  const record = readRecord(payload);
  const out: RegisteredEndpoint = {};
  if (typeof record.machine_id === 'string') out.machine_id = record.machine_id;
  if (typeof record.client_type === 'string') out.client_type = record.client_type;
  if (typeof record.status === 'string') out.status = record.status;
  if (typeof record.online === 'boolean') out.online = record.online;
  return out;
}
