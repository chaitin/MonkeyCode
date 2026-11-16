/**
 * [INPUT]: 依赖注入的 AcpClient 与会话写层相同的 ACP 连接。
 * [OUTPUT]: 提供上传槽位的 create / status / complete / cancel 四个控制面调用，并校验回执。
 * [POS]: 上传的控制面出口；字节传输在 src/native/file-transfer，两者由 src/upload 编排。
 * [PROTOCOL]: 见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §8.8.2；
 *             complete 属于操作信封，必须带 _meta.operationId。
 */

import { ApiError } from './http';
import type { AcpClient } from '../services';
import { uuidV4 } from '../lib/id';
import { t } from '../i18n';

/** 与 runtime 的上传上限一致，用于界面提前拦住过大的文件。 */
export const UPLOAD_MAX_FILE_BYTES = 64 * 1024 * 1024;

export type UploadState = 'uploading' | 'completed';

export interface UploadSnapshot {
  uploadId: string;
  sessionId: string;
  name: string;
  size: number;
  sha256: string;
  /** 服务端已接收的字节数 */
  offset: number;
  state: UploadState;
  expiresAt?: string;
}

export interface CreateUploadParams {
  sessionId: string;
  uploadId: string;
  name: string;
  size: number;
  sha256: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * 解析上传回执。
 *
 * 只信任自己请求过的身份：服务端如果把 uploadId 或会话串了，
 * 继续传下去会把文件落到别的槽位，这里必须当场拒绝。
 */
function parseSnapshot(value: unknown, expected: CreateUploadParams): UploadSnapshot {
  const row = asRecord(value);
  const invalid = (): never => {
    throw new ApiError('invalid_upload_response', 0, t('c7.badUploadReceipt'));
  };
  if (!row) return invalid();
  if (
    row.uploadId !== expected.uploadId ||
    row.sessionId !== expected.sessionId ||
    row.name !== expected.name ||
    row.size !== expected.size ||
    row.sha256 !== expected.sha256
  ) {
    return invalid();
  }
  const offset = row.offset;
  const state = row.state;
  if (
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > expected.size ||
    (state !== 'uploading' && state !== 'completed')
  ) {
    return invalid();
  }
  return {
    uploadId: expected.uploadId,
    sessionId: expected.sessionId,
    name: expected.name,
    size: expected.size,
    sha256: expected.sha256,
    offset,
    state,
    expiresAt: typeof row.expiresAt === 'string' ? row.expiresAt : undefined,
  };
}

/** 把 ACP 层的错误转成带 code 的 ApiError，界面文案与重试判断都靠它。 */
function asApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : 'upload_transfer_failed';
  const message = error instanceof Error ? error.message : undefined;
  return new ApiError(code, 0, message ?? code);
}

/**
 * 取上传链路的错误码，**不要**把未知错误一律压成 upload_transfer_failed。
 *
 * 原生模块 reject 的是普通 Error（带 `code` 字符串），不是 ApiError。
 * 以前各层都写 `error instanceof ApiError ? error.code : 'upload_transfer_failed'`，
 * 于是 `invalid_upload_request`、`upload_source_unavailable`、
 * `upload_storage_unavailable` 这些真实原因全被压成同一句「上传中断」，
 * 排查时看不出任何东西。凡是带 code 的一律原样保留。
 */
export function uploadErrorCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.length > 0) return code;
  return 'upload_transfer_failed';
}

async function call<T>(
  client: AcpClient,
  method: string,
  params: Record<string, unknown>,
): Promise<T> {
  try {
    return await client.request<T>(method, params);
  } catch (error) {
    throw asApiError(error);
  }
}

/** 创建槽位；同一 uploadId 重试参数必须一致。 */
export async function createUpload(
  client: AcpClient,
  params: CreateUploadParams,
): Promise<UploadSnapshot> {
  const result = await call<unknown>(client, '_monkeyai/uploads/create', {
    sessionId: params.sessionId,
    uploadId: params.uploadId,
    name: params.name,
    size: params.size,
    sha256: params.sha256,
  });
  return parseSnapshot(result, params);
}

/** 查询已落盘偏移；续传前用它对齐。 */
export async function uploadStatus(
  client: AcpClient,
  params: CreateUploadParams,
): Promise<UploadSnapshot> {
  const result = await call<unknown>(client, '_monkeyai/uploads/status', {
    sessionId: params.sessionId,
    uploadId: params.uploadId,
  });
  return parseSnapshot(result, params);
}

/**
 * 提交完成；服务端校验摘要后原子发布。
 *
 * 返回的快照已经是 completed，调用方不必再查一次状态。
 */
export async function completeUpload(
  client: AcpClient,
  params: CreateUploadParams,
): Promise<UploadSnapshot> {
  const result = await call<unknown>(client, '_monkeyai/uploads/complete', {
    sessionId: params.sessionId,
    uploadId: params.uploadId,
    _meta: { operationId: uuidV4() },
  });
  return parseSnapshot(result, params);
}

/** 取消槽位；失败不影响已经完成的上传，调用方按 best-effort 处理。 */
export async function cancelUpload(
  client: AcpClient,
  sessionId: string,
  uploadId: string,
): Promise<void> {
  await call<unknown>(client, '_monkeyai/uploads/cancel', { sessionId, uploadId });
}
