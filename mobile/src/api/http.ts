/**
 * [INPUT]: 依赖全局 fetch 与统一错误类型。
 * [OUTPUT]: 发送带超时和 Bearer 令牌的 JSON 请求。调用方已取消时直接返回 AbortError。
 * [POS]: 控制面 HTTP 传输层。错误形状见 docs/IMPLEMENTATION-NOTES.md 第 5 节。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { pathTemplate } from '../log/redact';

const log = createLogger('http');

/** API 失败。code 来自服务端 error.code，或本端归一的传输错误码。 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
    /** 429 时服务端给的冷却时长（毫秒）；没有该响应头时为 undefined。 */
    readonly retryAfterMs?: number,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

/** 本端产生的错误码（非服务端下发）。 */
export const ClientError = {
  network: 'network_error',
  timeout: 'request_timeout',
  invalidResponse: 'invalid_response',
  unauthorized: 'unauthorized',
} as const;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** 已序列化的请求体 */
  body?: unknown;
  /** 表单编码（OAuth 端点要求） */
  form?: Record<string, string | number>;
  /** Multipart text fields; fetch supplies the boundary (feedback has no attachment here). */
  multipart?: Record<string, string>;
  /** Bearer token；不传则匿名请求 */
  token?: string;
  headers?: Record<string, string>;
  /** 读取成功回包的版本，用于后续条件写入。 */
  onResponseHeaders?: (headers: Headers) => void;
  timeoutMs?: number;
  /** 不跟随重定向；控制面关键接口一律开启 */
  noRedirect?: boolean;
  signal?: AbortSignal;
  /**
   * 这个接口的 503 属于预期（例如「服务端暂不提供这个能力」）。
   *
   * 置 true 时**只有 503** 的日志降级成 info：这类失败对用户没有后果，
   * 打在 warn 里只会让终端 Console 看起来像出了故障。
   * 400 / 401 / 403 等仍然按 warn 打——那些是真问题（字段错、票失效），
   * 藏起来会让排查失去唯一线索。异常一律照常抛出。
   */
  quietFailure?: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;

/** 归一服务端 baseURL：去掉末尾斜杠。 */
export function normalizeServerUrl(value: string): string {
  const trimmed = value.trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError('invalid_server', 0, 'server must be http(s)');
  }
  if (parsed.username || parsed.password) {
    throw new ApiError(
      'invalid_server',
      0,
      'server must not carry credentials',
    );
  }
  if (parsed.search || parsed.hash) {
    throw new ApiError('invalid_server', 0, 'server must not carry query');
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(
    /\/+$/,
    '',
  )}`;
}

/**
 * 解析 Retry-After。既可能是秒数，也可能是 HTTP 日期。
 * 解析不了返回 undefined，调用方用自己的退避策略。
 */
function readRetryAfter(response: Response): number | undefined {
  let raw: string | null | undefined;
  try {
    raw = (response as { headers?: Headers }).headers?.get('retry-after');
  } catch {
    return undefined;
  }
  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.floor(seconds * 1000);
  }
  const at = Date.parse(raw);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return undefined;
}

/** 从响应体里取服务端错误码；拿不到就用状态码兜底。 */
async function failure(
  response: Response,
  label: string,
  quiet = false,
): Promise<ApiError> {
  let code = `http_${response.status}`;
  let message: string | undefined;
  try {
    const text = await response.text();
    // 打印原始正文前 500 字符：登录失败最常见的原因就藏在这里
    const describe = quiet ? log.info : log.warn;
    describe(`${label} 响应正文`, { body: text.slice(0, 500) });
    if (text) {
      const body = JSON.parse(text) as {
        error?: { code?: string; message?: string } | string;
        error_description?: string;
      };
      // OAuth 端点是 {"error":"invalid_grant"}，控制面是 {"error":{"code":...}}
      if (typeof body.error === 'string') {
        code = body.error;
        message = body.error_description;
      } else if (body.error?.code) {
        code = body.error.code;
        message = body.error.message;
      }
    }
  } catch {
    /* 非 JSON 响应，保留状态码 */
  }
  if (response.status === 401 && code.startsWith('http_')) {
    code = ClientError.unauthorized;
  }
  return new ApiError(
    code,
    response.status,
    message ?? `${label} ${code}`,
    response.status === 429 ? readRetryAfter(response) : undefined,
  );
}

/**
 * 发一次请求并返回解析后的 JSON。
 * 超时返回 ApiError，调用方取消返回 AbortError。
 */
export async function requestJson<T>(
  url: string,
  options: RequestOptions = {},
  label = 'request',
): Promise<T> {
  const {
    method = 'GET',
    body,
    form,
    multipart,
    token,
    headers = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    noRedirect,
    signal,
    quietFailure = false,
  } = options;

  if (signal?.aborted) {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  const finalHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...headers,
  };
  let payload: string | FormData | undefined;
  if (multipart) {
    const data = new FormData();
    for (const [key, value] of Object.entries(multipart))
      data.append(key, value);
    payload = data;
  } else if (form) {
    finalHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(form)) {
      params.set(key, String(value));
    }
    payload = params.toString();
  } else if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (token) finalHeaders.Authorization = `Bearer ${token}`;

  const started = Date.now();
  log.info(`${method} ${label} 发出`, { url });
  /** 失败统一出口：只记路径模板、状态码与耗时，不记 URL 查询与正文。 */
  const reportFailure = (code: string, status: number, quiet: boolean): void => {
    logEvent('req.http.result', quiet ? 'info' : 'warn', {
      scope: 'http',
      http_method: method,
      label,
      path: pathTemplate(url),
      status,
      code,
      ms: Date.now() - started,
      quiet,
    });
  };
  try {
    const response = await fetch(url, {
      method,
      headers: finalHeaders,
      body: payload,
      redirect: noRedirect ? 'error' : 'follow',
      signal: controller.signal,
    });
    const cost = Date.now() - started;
    if (!response.ok) {
      // 只有 503 走静默；400/401/403 这些是真问题，保留 warn
      const quiet = quietFailure && response.status === 503;
      const describe = quiet ? log.info : log.warn;
      describe(`${method} ${label} 返回 ${response.status} (${cost}ms)`);
      const apiError = await failure(response, label, quiet);
      reportFailure(apiError.code, response.status, quiet);
      throw apiError;
    }
    log.info(`${method} ${label} 成功 ${response.status} (${cost}ms)`);
    options.onResponseHeaders?.(response.headers);
    const text = await response.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError(ClientError.invalidResponse, response.status);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      // 主动取消与超时要区分：调用方据此决定是否重试
      if (signal?.aborted) {
        log.warn(`${method} ${label} 被取消`);
        throw error;
      }
      log.error(`${method} ${label} 超时 (${timeoutMs}ms)`);
      reportFailure(ClientError.timeout, 0, quietFailure);
      throw new ApiError(ClientError.timeout, 0);
    }
    log.error(`${method} ${label} 网络失败`, describeError(error));
    reportFailure(ClientError.network, 0, quietFailure);
    throw new ApiError(ClientError.network, 0, (error as Error)?.message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** 拼接服务端路径；base 不带尾斜杠，path 必须以 / 开头。 */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${
    path.startsWith('/') ? path : `/${path}`
  }`;
}
