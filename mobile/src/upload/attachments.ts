/**
 * [INPUT]: 依赖 src/api/uploads 的控制面、src/native/file-transfer 的字节通道与设备票据。
 * [OUTPUT]: 提供附件列表模型、字节格式化与「选择 → 摘要 → 建槽 → 分块 → 完成」一条龙上传。
 * [POS]: 附件从界面到协议的编排层；对话页与新建任务页共用，页面只关心进度与结果。
 * [PROTOCOL]: 每步的参数见 api/uploads 的头注释；票来自 deviceService.ticket，
 *             数据面地址固定为 {httpBase}uploads/{uploadId}。
 */

import { ApiError, joinUrl } from '../api/http';
import {
  completeUpload,
  createUpload,
  uploadErrorCode,
  uploadStatus,
  type CreateUploadParams,
} from '../api/uploads';
import { createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { bytesBucket } from '../log/redact';
import { uuidV4 } from '../lib/id';
import {
  digestFile,
  MAX_UPLOAD_FILE_BYTES,
  pickFile,
  pickImage,
  waitForAttachmentSheetDismissal,
  uploadFile,
  type PickedFile,
} from '../native/file-transfer';
import { deviceService } from '../store/devices';
import type { AcpClient } from '../services';
import { t } from '../i18n';

const log = createLogger('upload');

/** 界面上的一条附件。key 只在本机用，不参与协议。 */
export interface PendingAttachment {
  key: string;
  uri: string;
  name: string;
  size: number;
  /** 上传进度 0–1；还没开始时为 0 */
  progress: number;
  /** 完成的槽位 id；发送时用它引用附件 */
  uploadId?: string;
  state: 'ready' | 'uploading' | 'done' | 'failed';
  /** 失败原因码，取 error-text 的码表 */
  error?: string;
}

/** 上传完成、可以直接放进消息的引用。 */
export interface UploadedAttachment {
  uploadId: string;
  name: string;
}

/** 一次消息最多带几个附件；与 runtime 的 32 上限留出余量。 */
export const MAX_ATTACHMENTS_PER_MESSAGE = 8;

/** 字节数转人话：`12.3 MB`、`860 KB`。整数不带小数点。 */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${Math.round(size)} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${unit(kb)} KB`;
  return `${unit(kb / 1024)} MB`;
}

function unit(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value < 10 ? value.toFixed(1) : String(Math.round(value));
}

/** 从系统选择器挑一个文件；取消返回 null。超过上限时抛 upload_too_large。 */
export type AttachmentSource = 'file' | 'image';

export async function chooseAttachment(source: AttachmentSource = 'file'): Promise<PendingAttachment | null> {
  await waitForAttachmentSheetDismissal();
  const picked = await (source === 'image' ? pickImage() : pickFile());
  if (!picked) return null;
  if (picked.size > MAX_UPLOAD_FILE_BYTES) {
    throw new ApiError(
      'upload_too_large',
      0,
      t('c7.fileTooLarge', {
        size: formatBytes(MAX_UPLOAD_FILE_BYTES),
      }),
    );
  }
  return {
    key: uuidV4(),
    uri: picked.uri,
    name: picked.name,
    size: picked.size,
    progress: 0,
    state: 'ready',
  };
}

function toParams(
  sessionId: string,
  file: PickedFile,
  uploadId: string,
  sha256: string,
): CreateUploadParams {
  return {
    sessionId,
    uploadId,
    name: file.name,
    size: file.size,
    sha256,
  };
}

/**
 * 上传一个附件并返回它的槽位。
 *
 * 顺序不能换：服务端 create 时要摘要，complete 时要已落盘偏移；
 * 中途断线时先把状态查回来再续传，避免从 0 重传整个文件。
 */
export async function uploadAttachment(
  machineId: string,
  client: AcpClient,
  sessionId: string,
  file: PickedFile,
  onProgress?: (progress: number) => void,
): Promise<UploadedAttachment> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new ApiError('upload_too_large', 0, t('c5.fileTooLargeShort'));
  }
  const stopped = log.timed(t('c5.uploadAttachment'));
  const uploadStartedAt = Date.now();
  try {
    const sha256 = await digestFile(file.uri);
    const uploadId = uuidV4();
    const params = toParams(sessionId, file, uploadId, sha256);

    let snapshot = await createUpload(client, params);
    if (snapshot.state === 'completed') {
      stopped();
      logEvent('upload.result', 'info', {
        scope: 'upload',
        count: 1,
        bytes_bucket: bytesBucket(file.size),
        ms: Date.now() - uploadStartedAt,
      });
      return { uploadId, name: file.name };
    }

    const ticket = await deviceService.ticket(machineId);
    if (!ticket.scopes.includes('files:write')) {
      // 票里没有写权限时字节通道必然 401；直接说清缺什么，别让它变成「上传中断」
      throw new ApiError('uploads_unavailable', 0, t('c5.deviceNoUpload'));
    }
    const url = joinUrl(ticket.httpBase, `/uploads/${uploadId}`);

    let attempt = 0;
    while (snapshot.state !== 'completed') {
      try {
        await uploadFile(
          {
            uri: file.uri,
            url,
            ticket: ticket.ticket,
            sessionId,
            uploadId,
            size: file.size,
            offset: snapshot.offset,
          },
          event => {
            if (event.total > 0) onProgress?.(Math.min(1, event.sent / event.total));
          },
        );
        snapshot = await completeUpload(client, params);
      } catch (error) {
        // 偏移不一致说明服务端落到了别的位置：查一次再从服务端的偏移续传
        if (uploadErrorCode(error) === 'upload_offset_mismatch' && attempt === 0) {
          attempt += 1;
          snapshot = await uploadStatus(client, params);
          continue;
        }
        throw error;
      }
    }
    onProgress?.(1);
    stopped();
    logEvent('upload.result', 'info', {
      scope: 'upload',
      count: 1,
      bytes_bucket: bytesBucket(file.size),
      ms: Date.now() - uploadStartedAt,
      attempts: attempt + 1,
    });
    return { uploadId, name: file.name };
  } catch (error) {
    /*
      保留原生给的码：`invalid_upload_request`（参数缺失，最典型的是
      字段名对不上）、`upload_source_unavailable`（读不到文件）、
      `upload_storage_unavailable`（票不对）、`upload_source_changed`
      （文件在传的过程中变了）…… 以前层级之间一律压成
      upload_transfer_failed，界面上全叫「上传中断」，看不出是哪一环。

      这里只做两件事：留一条带码的日志、把错误原样往上抛。
    */
    const code = uploadErrorCode(error);
    log.warn('附件上传失败', {
      code,
      name: file.name,
      size: file.size,
      ...describeError(error),
    });
    // 不记文件名：只留大小分桶与错误码
    logEvent('upload.result', 'warn', {
      scope: 'upload',
      count: 1,
      bytes_bucket: bytesBucket(file.size),
      ms: Date.now() - uploadStartedAt,
      code,
    });
    stopped(error);
    throw error instanceof ApiError
      ? error
      : new ApiError(code, 0, error instanceof Error ? error.message : code);
  }
}
