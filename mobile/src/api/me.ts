/**
 * [INPUT]: 依赖 src/api/http 的 requestJson 与 ApiError。
 * [OUTPUT]: 提供 GET /api/v1/me 的调用与 AuthUser 归一。
 * [POS]: 账号信息接口层；登录后确认身份，设置页展示账号也用它。
 * [PROTOCOL]: 响应字段 {id,name,email,avatar_url,role,status,joined_at,last_login_at}，
 *             见 docs/IMPLEMENTATION-NOTES.md 2.1 第 ⑦ 步。
 *             avatar_url 只有走 SSO 的账号才有，本地账号不返回。
 */

import type { AuthUser } from '../types';
import { ApiError, ClientError, joinUrl, requestJson } from './http';
import { t } from '../i18n';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只收 id 与 name；email 缺失或非字符串时省略，不让界面拿到 undefined 字符串。 */
export function normalizeMe(payload: unknown): AuthUser {
  if (!isRecord(payload)) {
    throw new ApiError(ClientError.invalidResponse, 0, t('c5.badMeResponse'));
  }
  const id = payload.id;
  const name = payload.name;
  if (typeof id !== 'string' || !id) {
    throw new ApiError(ClientError.invalidResponse, 0, t('c5.meMissingId'));
  }
  if (typeof name !== 'string' || !name) {
    throw new ApiError(ClientError.invalidResponse, 0, t('c5.meMissingName'));
  }
  const user: AuthUser = { id, name };
  const email = payload.email;
  if (typeof email === 'string' && email) user.email = email;
  // 字段名是下划线风格的 avatar_url；空串当作没有，避免界面拿空字符串去请求
  const avatarUrl = payload.avatar_url;
  if (typeof avatarUrl === 'string' && avatarUrl) user.avatarUrl = avatarUrl;
  return user;
}

/** 取当前令牌对应的用户。401 由上层转成「需要重新登录」。 */
export async function fetchMe(options: {
  serverUrl: string;
  accessToken: string;
  signal?: AbortSignal;
}): Promise<AuthUser> {
  const payload = await requestJson<unknown>(
    joinUrl(options.serverUrl, '/api/v1/me'),
    { token: options.accessToken, signal: options.signal },
    'me',
  );
  return normalizeMe(payload);
}
