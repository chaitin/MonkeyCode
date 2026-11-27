/**
 * [INPUT]: 依赖 src/api/http 的请求层、src/lib/contract 的读取结果解包与 messageTime 兜底。
 * [OUTPUT]: 提供 POST {httpBase}read/session 的读取入口：历史分页、会话大状态与待发送队列。
 * [POS]: 会话读取的唯一 HTTP 出口；store 与界面不自己拼 URL，也不解外层 result。
 * [PROTOCOL]: 响应外层多包一层 {"result":…}，失败为 {"error":{…}}；见 IMPLEMENTATION-NOTES 4.5。
 */

import { ApiError, ClientError, joinUrl, requestJson } from './http';
import { unwrapReadResult } from '../lib/contract';
import { t } from '../i18n';

/** 读取通道固定路径；httpBase 自带尾斜杠，joinUrl 会归一。 */
export const SESSION_READ_PATH = '/read/session';

/**
 * 交互正文读取路径。
 *
 * 服务端发 `_monkeyai/session/interaction/request` 时只带引用
 * （sessionId / requestId / interactionVersion / deliveryId / kind），
 * 问题与选项正文要到这里取——这与审批的标准方法不同，
 * `session/request_permission` 才把 toolCall 与 options 直接放在请求里。
 */
export const INTERACTION_READ_PATH = '/read/interaction';

/** 与桌面端 runtime-read 对齐的读超时：历史可能很大。 */
export const SESSION_READ_TIMEOUT_MS = 120_000;

/** 本通道支持的方法白名单。 */
export type SessionReadMethod =
  | '_monkeyai/session/tool_output'
  | '_monkeyai/session/messages'
  | '_monkeyai/session/state/get'
  | '_monkeyai/session/queue';

/** 一次读取所需的连接参数；票据来自 deviceService.ticket。 */
export interface SessionReadTransport {
  /** 形如 http://host/api/v1/endpoints/<uuid>/proxy/ */
  httpBase: string;
  ticket: string;
  timeoutMs?: number;
}

export interface SessionMessagesParams {
  reading?: 'open' | 'tail' | 'page' | 'steps';
  messageId?: string;
  sessionId: string;
  /** 一页的消息条数；服务端上限由 readMaxBytes 约束 */
  limit: number;
  /** 翻页游标；首次不传（等价于从最新往回读） */
  cursor?: string;
  /**
   * 翻页方向。
   *
   * 缺省是 `older`：从游标往回读，用于上拉加载更早。
   * `newer` 从游标往后读，是「缓存之后的新消息」这条路径的唯一实现方式——
   * 不传方向就得整页重拉，长会话白等几秒。
   */
  direction?: 'older' | 'newer';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * 服务端错误体转 ApiError。
 * 该通道失败时返回 `{ error: { code, message, data? } }`，
 * 而 HTTP 状态可能是 200，因此不能只靠 requestJson 的 !ok 分支。
 */
function toApiError(error: unknown, status: number): ApiError {
  const record = asRecord(error);
  const code =
    typeof record?.code === 'string' && record.code
      ? record.code
      : ClientError.invalidResponse;
  const message =
    typeof record?.message === 'string' && record.message
      ? record.message
      : code;
  return new ApiError(code, status, message);
}

/**
 * 发一次读取请求并剥掉外层 result。
 *
 * 失败分两处拦：HTTP 非 2xx 由 requestJson 归一；2xx 但体内带 error 的在这里转 ApiError。
 */
export async function readSession<T>(
  transport: SessionReadTransport,
  method: SessionReadMethod,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const url = joinUrl(transport.httpBase, SESSION_READ_PATH);
  const body = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: { method, params },
      token: transport.ticket,
      noRedirect: true,
      timeoutMs: transport.timeoutMs ?? SESSION_READ_TIMEOUT_MS,
      signal,
    },
    'read/session',
  );

  const envelope = asRecord(body);
  if (envelope && envelope.error !== undefined) {
    throw toApiError(envelope.error, 200);
  }

  const result = unwrapReadResult(body);
  if (result === undefined || result === null) {
    throw new ApiError(
      ClientError.invalidResponse,
      200,
      t('sr.noResult'),
    );
  }
  return result as T;
}

/** 读一页会话消息（原始结构，归一在 src/session/normalize）。 */
export async function readSessionMessages(
  transport: SessionReadTransport,
  params: SessionMessagesParams,
): Promise<Record<string, unknown>> {
  const request: Record<string, unknown> = {
    sessionId: params.sessionId,
    limit: params.limit,
  };
  // cursor 只在翻页时出现；显式省略避免服务端把空串当游标
  if (params.cursor) request.cursor = params.cursor;
  // 方向只在增量时显式给：首屏省略即服务端默认的 older（最新一页）
  if (params.direction) request.direction = params.direction;
  if (params.reading) request._meta = { reading: params.reading };
  if (params.messageId) request.messageId = params.messageId;

  const result = await readSession<unknown>(
    transport,
    '_monkeyai/session/messages',
    request,
  );
  const record = asRecord(result);
  if (!record) {
    throw new ApiError(
      ClientError.invalidResponse,
      200,
      t('sr.badMessages'),
    );
  }
  return record;
}

/** 读会话大状态（文件 / 任务 / 计划 / 资源选择）；本阶段只记录。 */
export async function readSessionState(
  transport: SessionReadTransport,
  sessionId: string,
): Promise<Record<string, unknown>> {
  const result = await readSession<unknown>(
    transport,
    '_monkeyai/session/state/get',
    { sessionId },
  );
  const record = asRecord(result);
  if (!record) {
    throw new ApiError(
      ClientError.invalidResponse,
      200,
      t('sr.badStatus'),
    );
  }
  return record;
}

/* ---------------- 待发送队列 ---------------- */

/**
 * 读一次会话的待发送队列（`action: 'get'`）。
 *
 * 队列正文走数据通道而不是控制连接：附件与长正文会把 ACP 帧撑大，
 * 而且协商 queueHTTP 之后远程连接的状态通知里只有 `queueChanged`，
 * 正文只能从这里拿。写操作（add / remove）仍走 ACP，见 src/session/writer。
 */
export async function readSessionQueue(
  transport: SessionReadTransport,
  sessionId: string,
): Promise<Record<string, unknown>> {
  const result = await readSession<unknown>(
    transport,
    '_monkeyai/session/queue',
    { sessionId, action: 'get' },
  );
  const record = asRecord(result);
  if (!record) {
    throw new ApiError(ClientError.invalidResponse, 200, t('sr.badQueue'));
  }
  return record;
}

/* ---------------- 交互正文（审批 / 提问） ---------------- */

/**
 * 一条交互请求的引用。
 *
 * ACP 帧里只有这几项：正文可能很大（长选项说明、多道题），
 * 放帧里会把整条连接堵住，所以正文单独走 HTTP。
 */
export interface InteractionReference {
  sessionId: string;
  requestId: string;
  interactionVersion: string;
  deliveryId: string;
  kind: 'permission' | 'question';
}

/**
 * 读一条交互请求的正文。
 *
 * 请求体与 /read/session 同构（method + params），方法名实测是
 * `_monkeyai/session/interaction/get`——文档只给了路径没给样例，
 * 这个名字是打真机确认过的：别的名字会回 403 permission_denied。
 *
 * 返回值原样透传：提问含 `questions`，审批含 `toolCall` 与 `options`，
 * 归一交给 src/session/interaction。
 */
export async function readInteraction(
  transport: SessionReadTransport,
  reference: InteractionReference,
): Promise<Record<string, unknown>> {
  const url = joinUrl(transport.httpBase, INTERACTION_READ_PATH);
  const body = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: {
        method: '_monkeyai/session/interaction/get',
        params: reference,
      },
      token: transport.ticket,
      noRedirect: true,
      timeoutMs: transport.timeoutMs ?? SESSION_READ_TIMEOUT_MS,
    },
    'read/interaction',
  );

  const envelope = asRecord(body);
  if (envelope && envelope.error !== undefined) {
    throw toApiError(envelope.error, 200);
  }

  const result = unwrapReadResult(body);
  const record = asRecord(result);
  if (!record) {
    throw new ApiError(ClientError.invalidResponse, 200, t('sr.badInteraction'));
  }
  // 正文可能直接是 params，也可能再包一层 { params }：两种都认
  return asRecord(record.params) ?? record;
}
