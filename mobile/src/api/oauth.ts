/**
 * [INPUT]: 依赖全局 fetch、src/api/http 的错误归一与地址工具。
 * [OUTPUT]: 提供授权码换票、refresh_token 刷新、token 撤销三个 OAuth 端点调用。
 * [POS]: 登录的协议层；只做表单编码与响应归一，不持有状态、不碰凭据存储。
 * [PROTOCOL]: 端点为 POST {server}/oauth/token 与 POST {server}/oauth/revoke，
 *             表单编码；字段时序见 docs/IMPLEMENTATION-NOTES.md 2.1 第 ⑥ 步。
 */

import { OAUTH_CLIENT_ID, OAUTH_REDIRECT_URI } from '../config';
import { ApiError, ClientError, joinUrl } from './http';
import { t } from '../i18n';
import { logEvent } from '../log';

/** OAuth 端点的超时；与 Go 端 identity.go 的 httpTimeout 一致。 */
export const OAUTH_TIMEOUT_MS = 15_000;

/**
 * refresh token 的日志前缀：原文前 8 位。
 *
 * 服务端只存 sha256，没有明文，所以摘要没法拿来和线上数据对照；
 * 记原文前缀才能配合「时间点 + 用户」在服务端日志/数据库里定位是哪一版。
 * 长度固定 8 位：48 字节随机令牌的空间下碰撞可以忽略，
 * 而 8 个 base64url 字符不足以还原令牌（剩余 56 字节仍是密码学强度）。
 *
 * 只在 refresh 结果里出现，不随普通请求落盘。
 */
export function refreshTokenPrefix(token: string): string {
  return token.slice(0, 8);
}

/**
 * 一次换票/刷新的结果。
 *
 * 不复用 AuthSession：这里只有服务端给的原始字段，
 * 用户信息与到期时刻由 src/auth/session.ts 补上。
 */
export interface TokenGrant {
  accessToken: string;
  /** 刷新响应可能不返回新的 refresh_token，此时调用方沿用旧的。 */
  refreshToken?: string;
  tokenType: string;
  /** 有效期（秒）。实测 3600，不是票据的 900。 */
  expiresIn: number;
  /** 授权族 ID；刷新响应可能省略。 */
  grantId?: string;
  /** scope 已按空格拆分；响应省略该字段时为 undefined。 */
  scopes?: string[];
}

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

/** expires_in 允许数字或数字字符串，其余一律视为非法。 */
function readSeconds(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.floor(parsed);
}

/**
 * 从响应体里取错误码。服务端可能给 OAuth 标准形状 `{"error":"invalid_grant"}`
 * 或控制面的 `{"error":{"code":"invalid_grant"}}`，两种都要认。
 *
 * 为什么不用 http.ts 的 failure()：它只看 `error.code`，
 * 标准 OAuth 形状会被降级成 `http_400`，刷新时就没法区分
 * 「授权失效」与「服务端临时故障」—— 前者必须清凭据，后者必须保留。
 */
function readError(body: unknown): { code?: string; description?: string } {
  if (!isRecord(body)) return {};
  const raw = body.error;
  if (typeof raw === 'string' && raw) {
    const description = readString(body, 'error_description');
    return description ? { code: raw, description } : { code: raw };
  }
  if (isRecord(raw)) {
    const code = readString(raw, 'code');
    const description = readString(raw, 'message');
    if (!code) return {};
    return description ? { code, description } : { code };
  }
  return {};
}

/**
 * 发一次表单请求。
 * 超时与网络失败都归一成 ApiError，服务端错误码原样透出。
 */
async function postForm(
  serverUrl: string,
  path: string,
  form: Record<string, string>,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetch(joinUrl(serverUrl, path), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form).toString(),
      signal: controller.signal,
    });
    const text = await response.text();
    let body: unknown;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        // 非 JSON（例如网关的 HTML 错误页）：保留状态码，不猜内容
        body = undefined;
      }
    }
    if (!response.ok) {
      const { code, description } = readError(body);
      const resolved = code ?? `http_${response.status}`;
      throw new ApiError(
        resolved,
        response.status,
        description ?? `${label} ${resolved}`,
      );
    }
    return body;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      if (signal?.aborted) throw error;
      throw new ApiError(ClientError.timeout, 0, t('oa.timeout'));
    }
    throw new ApiError(ClientError.network, 0, (error as Error)?.message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 归一换票响应。
 *
 * `scope` 在响应里是 ASCII 升序、空格分隔的串；拆成数组，
 * 让上层能直接和 BUSINESS_SCOPES 求交集。
 */
export function parseTokenGrant(body: unknown): TokenGrant {
  if (!isRecord(body)) {
    throw new ApiError(ClientError.invalidResponse, 0, t('oa.badToken'));
  }
  const accessToken = readString(body, 'access_token');
  if (!accessToken) {
    throw new ApiError(ClientError.invalidResponse, 0, t('oa.missingAccess'));
  }
  const expiresIn = readSeconds(body.expires_in);
  if (expiresIn === null) {
    throw new ApiError(ClientError.invalidResponse, 0, t('oa.badExpires'));
  }

  const grant: TokenGrant = {
    accessToken,
    tokenType: readString(body, 'token_type') ?? 'Bearer',
    expiresIn,
  };
  const nextRefreshToken = readString(body, 'refresh_token');
  if (nextRefreshToken) grant.refreshToken = nextRefreshToken;
  const grantId = readString(body, 'grant_id');
  if (grantId) grant.grantId = grantId;
  const scope = readString(body, 'scope');
  if (scope !== undefined) {
    grant.scopes = scope.split(' ').filter(Boolean);
  }
  return grant;
}

/** 授权码换票。client_id 与 redirect_uri 必须与授权时完全一致。 */
export async function exchangeCode(options: {
  serverUrl: string;
  code: string;
  codeVerifier: string;
  redirectUri?: string;
  signal?: AbortSignal;
}): Promise<TokenGrant> {
  const body = await postForm(
    options.serverUrl,
    '/oauth/token',
    {
      grant_type: 'authorization_code',
      client_id: OAUTH_CLIENT_ID,
      redirect_uri: options.redirectUri ?? OAUTH_REDIRECT_URI,
      code: options.code,
      code_verifier: options.codeVerifier,
    },
    'token',
    options.signal,
  );
  const grant = parseTokenGrant(body);
  if (!grant.refreshToken) {
    // 没有 refresh_token 就无法续期，等于 1 小时后掉线；宁可在登录时失败
    throw new ApiError(
      ClientError.invalidResponse,
      0,
      t('oa.missingRefresh'),
    );
  }
  return grant;
}

/**
 * 用 refresh_token 续期。
 *
 * 失败分两类，调用方据此决定是否清凭据：
 * `invalid_grant` → 授权已失效，必须重新登录；网络错误 → 保留凭据下次重试。
 */
export async function refreshToken(options: {
  serverUrl: string;
  refreshToken: string;
  signal?: AbortSignal;
}): Promise<TokenGrant> {
  const startedAt = Date.now();
  const rtPrefix = refreshTokenPrefix(options.refreshToken);
  try {
    const body = await postForm(
      options.serverUrl,
      '/oauth/token',
      {
        grant_type: 'refresh_token',
        client_id: OAUTH_CLIENT_ID,
        refresh_token: options.refreshToken,
      },
      'refresh',
      options.signal,
    );
    const grant = parseTokenGrant(body);
    logEvent('auth.refresh.result', 'info', {
      scope: 'oauth',
      ok: true,
      ms: Date.now() - startedAt,
      rt_prefix: rtPrefix,
      // 服务端没有轮换时沿用旧值，两者相等就说明没换
      next_rt_prefix: refreshTokenPrefix(
        grant.refreshToken ?? options.refreshToken,
      ),
      rotated: Boolean(
        grant.refreshToken && grant.refreshToken !== options.refreshToken,
      ),
    });
    return grant;
  } catch (error) {
    /*
      刷新失败是「登录态丢失」链条里最关键的一条证据：
      invalid_grant 要让用户重登，网络/5xx 则保留凭据。
      错误对象在这里统一归一（code/status/msg 由日志层提取），不记 token。
    */
    logEvent('auth.refresh.result', 'warn', {
      scope: 'oauth',
      ok: false,
      ms: Date.now() - startedAt,
      rt_prefix: rtPrefix,
      error,
    });
    throw error;
  }
}

/**
 * 撤销一个 token（RFC 7009）。
 * public client 不需要 client_secret；token 已失效时服务端同样返回 200。
 */
export async function revokeToken(options: {
  serverUrl: string;
  token: string;
  /** refresh_token 或 access_token */
  tokenTypeHint?: 'refresh_token' | 'access_token';
  signal?: AbortSignal;
}): Promise<void> {
  const form: Record<string, string> = {
    client_id: OAUTH_CLIENT_ID,
    token: options.token,
  };
  if (options.tokenTypeHint) form.token_type_hint = options.tokenTypeHint;
  await postForm(options.serverUrl, '/oauth/revoke', form, 'revoke', options.signal);
}
