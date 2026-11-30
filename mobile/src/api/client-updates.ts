/**
 * [INPUT]: 依赖全局 fetch、当前登录服务器地址与共享 client_updates 协议。
 * [OUTPUT]: 匿名读取公开 branding 的 client_updates；网络/旧服务端返回 unavailable/absent。
 * [POS]: 手机端更新源发现边界；不读取 Logo、不使用账号凭据，也不依赖品牌展示解析。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { parseClientUpdates, type ClientUpdatesField } from '@monkeyai/protocol/client-updates';

export type ClientUpdatesReading = ClientUpdatesField | { state: 'unavailable' };

/** 响应体只有几个字段；超出说明对面不是这个服务。 */
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 8_000;

export function clientUpdatesUrl(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/, '')}/api/auth/v1/branding`;
}

export async function readClientUpdates(
  serverUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<ClientUpdatesReading> {
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
  let response: Response;
  try {
    response = await doFetch(clientUpdatesUrl(serverUrl), {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch {
    return { state: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) return { state: 'absent' };
  if (!response.ok) return { state: 'unavailable' };
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { state: 'unavailable' };
  }
  if (text.length > MAX_BYTES) return { state: 'unavailable' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: 'unavailable' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { state: 'unavailable' };
  return parseClientUpdates((value as Record<string, unknown>).client_updates);
}
