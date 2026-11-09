/**
 * [INPUT]: 依赖 src/config 的 REMOTE_ACP_FRAME_BYTES 与 src/lib/encoding 的 UTF-8 编码。
 * [OUTPUT]: 导出 assertFrameSize / frameBytes / payloadBytes，越界抛 code 为 remote_request_too_large 的错误。
 * [POS]: ACP 传输层最内层的尺寸保护；只做预算与序列化计数，不碰网络。
 * [PROTOCOL]: 预算按 {jsonrpc:'2.0', id:Number.MAX_SAFE_INTEGER, method, params} 计算，
 *             id 预留最长位数，保证任何真实请求都不会因 id 位数低估而越界。
 */

import { REMOTE_ACP_FRAME_BYTES } from '../config';
import { utf8 } from '../lib/encoding';

/** 与服务端 tunnel 帧限制对应的错误码，界面按码映射文案。 */
export const REMOTE_REQUEST_TOO_LARGE = 'remote_request_too_large';

/** 帧超过服务端上限。bytes 是估算出的实际字节数，便于日志定位。 */
export class FrameTooLargeError extends Error {
  readonly code = REMOTE_REQUEST_TOO_LARGE;

  constructor(
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(REMOTE_REQUEST_TOO_LARGE);
    this.name = 'FrameTooLargeError';
  }
}

/** 按 UTF-8 计算一段文本的字节数；不能改用 length，中文与 emoji 会少算。 */
export function utf8Bytes(value: string): number {
  return utf8(value).length;
}

/**
 * 请求帧的字节预算。
 *
 * 用最大安全整数充当 id，得到的是「这个 method + params 可能占用的最大字节数」，
 * 因此同一份 params 无论在什么 id 下发都不会超限。
 */
export function frameBytes(method: string, params?: unknown): number {
  const frame: Record<string, unknown> = {
    jsonrpc: '2.0',
    id: Number.MAX_SAFE_INTEGER,
    method,
  };
  // JSON.stringify 会丢掉 undefined 字段，预算也按「字段不存在」计算，两边保持一致
  if (params !== undefined) frame.params = params;
  return utf8Bytes(JSON.stringify(frame) ?? '');
}

/** 任意出站帧的实际字节数（应答、反向请求等没有 method 的帧用）。 */
export function payloadBytes(payload: unknown): number {
  return utf8Bytes(JSON.stringify(payload) ?? '');
}

/** 超过上限就抛 FrameTooLargeError；调用方捕获后按 code 处理即可。 */
export function assertFrameSize(method: string, params?: unknown): void {
  const bytes = frameBytes(method, params);
  if (bytes > REMOTE_ACP_FRAME_BYTES) {
    throw new FrameTooLargeError(bytes, REMOTE_ACP_FRAME_BYTES);
  }
}

/** 任意出站帧的尺寸检查。 */
export function assertPayloadSize(payload: unknown): void {
  const bytes = payloadBytes(payload);
  if (bytes > REMOTE_ACP_FRAME_BYTES) {
    throw new FrameTooLargeError(bytes, REMOTE_ACP_FRAME_BYTES);
  }
}
