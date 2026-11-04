/**
 * [INPUT]: 依赖 src/api/http 的请求层与 src/config 的 OAuth 客户端常量。
 * [OUTPUT]: 提供配对加入（join）与配对码换 token 两个调用，结果用判别联合表达。
 * [POS]: 配对流程的协议层；不持有状态、不碰凭据存储。
 * [PROTOCOL]:
 *   1. join 是匿名端点，凭二维码里的 secret 证明「扫到了屏幕上的码」。
 *   2. 换 token 复用 /oauth/token，grant_type 为 pairing_code，
 *      必须带 PKCE verifier；没有它换不到 token。
 *   3. 错误按 code 映射成状态而不是抛异常：轮询里的 pending / slow_down 是正常流程。
 */

import { OAUTH_CLIENT_ID } from '../config';
import { ApiError, ClientError, joinUrl, requestJson } from './http';

export const PAIRING_GRANT_TYPE =
  'urn:monkeyai:params:oauth:grant-type:pairing_code';

/** join 的输入；machineId 是本机安装级 id，仅用于让桌面端识别设备。 */
export interface JoinPairingInput {
  serverUrl: string;
  pairingId: string;
  secret: string;
  /** PKCE challenge（S256）。 */
  challenge: string;
  device: {
    machineId: string;
    displayName: string;
    platform: 'android' | 'ios' | 'harmonyos';
    osVersion: string;
    arch: string;
  };
  signal?: AbortSignal;
}

export interface JoinedPairing {
  /** 4-4 分组，如 `ABCD-EFGH`。 */
  userCode: string;
  deviceCode: string;
  /** 输入配对码剩下的秒数。 */
  expiresIn: number;
  /** 建议轮询间隔（秒）。 */
  interval: number;
}

export interface PairingToken {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  grantId?: string;
  scopes: string[];
}

export type PollResult =
  | { kind: 'token'; token: PairingToken }
  | { kind: 'pending' }
  | { kind: 'slow_down' }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'error'; code: string };

const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;
/** base64url 32 字节为 43 字符；服务端 device_code 同规格。 */
const DEVICE_CODE = /^[A-Za-z0-9_-]{40,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  return typeof value === 'string' && value ? value : undefined;
}

function readSeconds(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.floor(parsed);
}

/** 加入配对。响应形状不对时按本端错误码抛出，不把半成品交给界面。 */
export async function joinPairing(
  input: JoinPairingInput,
): Promise<JoinedPairing> {
  const body = await requestJson<unknown>(
    joinUrl(input.serverUrl, `/oauth/pairing/${input.pairingId}/join`),
    {
      method: 'POST',
      body: {
        secret: input.secret,
        code_challenge: input.challenge,
        code_challenge_method: 'S256',
        machine_id: input.device.machineId,
        display_name: input.device.displayName,
        platform: input.device.platform,
        os_version: input.device.osVersion,
        arch: input.device.arch,
      },
      noRedirect: true,
      signal: input.signal,
    },
    'pairing.join',
  );
  if (!isRecord(body)) throw new ApiError(ClientError.invalidResponse, 200);
  const userCode = readString(body, 'user_code');
  const deviceCode = readString(body, 'device_code');
  const expiresIn = readSeconds(body.expires_in);
  const interval = readSeconds(body.interval);
  if (
    !userCode ||
    !USER_CODE.test(userCode) ||
    !deviceCode ||
    !DEVICE_CODE.test(deviceCode) ||
    !expiresIn ||
    !interval
  ) {
    throw new ApiError(ClientError.invalidResponse, 200);
  }
  return { userCode, deviceCode, expiresIn, interval };
}

/**
 * 用配对码换 token。未批准时返回 `pending`，不是失败。
 * 轮询节流由服务端判定（`slow_down`），客户端据此自行加大间隔。
 */
export async function pollPairingToken(input: {
  serverUrl: string;
  deviceCode: string;
  verifier: string;
  signal?: AbortSignal;
}): Promise<PollResult> {
  try {
    const body = await requestJson<unknown>(
      joinUrl(input.serverUrl, '/oauth/token'),
      {
        method: 'POST',
        form: {
          grant_type: PAIRING_GRANT_TYPE,
          client_id: OAUTH_CLIENT_ID,
          device_code: input.deviceCode,
          code_verifier: input.verifier,
        },
        noRedirect: true,
        signal: input.signal,
      },
      'pairing.token',
    );
    if (!isRecord(body))
      return { kind: 'error', code: ClientError.invalidResponse };
    const accessToken = readString(body, 'access_token');
    const refreshToken = readString(body, 'refresh_token');
    const expiresIn = readSeconds(body.expires_in);
    if (!accessToken || !refreshToken || !expiresIn) {
      return { kind: 'error', code: ClientError.invalidResponse };
    }
    const scopes =
      typeof body.scope === 'string'
        ? body.scope.split(/\s+/).filter(Boolean)
        : [];
    return {
      kind: 'token',
      token: {
        accessToken,
        refreshToken,
        expiresIn,
        grantId: readString(body, 'grant_id'),
        scopes,
      },
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    switch (error.code) {
      case 'authorization_pending':
        return { kind: 'pending' };
      case 'slow_down':
        return { kind: 'slow_down' };
      case 'access_denied':
        return { kind: 'denied' };
      case 'expired_token':
        return { kind: 'expired' };
      default:
        return { kind: 'error', code: error.code };
    }
  }
}

/** 供界面判断「要不要停下来重新扫码」。 */
export function isTerminalFailure(result: PollResult): boolean {
  return (
    result.kind === 'denied' ||
    result.kind === 'expired' ||
    result.kind === 'error'
  );
}
