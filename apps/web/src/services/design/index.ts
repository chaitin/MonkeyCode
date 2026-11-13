/**
 * [INPUT]: 依赖窗口设备目标、能力服务和设计通知契约。
 * [OUTPUT]: 提供设计工具调用、二进制媒体分块上传与画布、评审、会话和图片功能状态订阅。
 * [POS]: 设计界面到 MCP 的边界；远程窗口尚未支持设计交互，调用前明确拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, CAPABILITY_SESSION_HEADER, runtimeCapabilityUrl, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_ACTIVITY, DESIGN_JURY_CHANGED, DESIGN_STATE_CHANGED, DESIGN_UI_MCP_NAME, ErrorCode, type CanvasChangedNotification, type CanvasActivityNotification, type CanvasJuryResult, type DesignTaskState } from '@monkeyai/protocol'
import { callCapability, onCapabilityNotification, type CallOptions } from '@/services/capabilities'
import { host, windowTarget } from '@/services/host'
import { runtimeFetch } from '@/services/host/runtime-fetch'
import { DESIGN_FEATURES_CHANGED, type DesignFeatures } from '@monkeyai/protocol'

// 设计能力的界面接口（docs/RUNTIME-ARCHITECTURE.md 4.6）：画布、媒体、设计目录与设计状态经 runtime 的 /cap
// 调设计能力（apps/design-provider）的 MCP 服务 monkeyai-design，参数与原来的 _monkeyai/design/* 方法同形。

/** 媒体处理（消除背景、分层、超分）由生图模型决定要多久；分层有进度时从最近一次进度重新计时 */
export const DESIGN_MEDIA_TIMEOUT_MS = 10 * 60_000

export function designCall<T>(tool: string, args: Record<string, unknown>, options?: CallOptions): Promise<T> {
  if (windowTarget()?.transport === 'relay') return Promise.reject(new Error(ErrorCode.remoteHostUnsupported))
  return callCapability<T>(DESIGN_UI_MCP_NAME, tool, args, options)
}

/** 文件字节不进入 MCP JSON；不重试追加，避免响应丢失后重复写入。 */
export async function designUploadChunk(sessionId: string, uploadId: string, offset: number, chunk: Blob, signal: AbortSignal): Promise<void> {
  if (windowTarget()?.transport === 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  signal.throwIfAborted()
  const endpoint = await host.getRuntimeEndpoint()
  signal.throwIfAborted()
  if (!endpoint) throw new Error(ErrorCode.runtimeUnavailable)
  const response = await runtimeFetch(endpoint, runtimeCapabilityUrl(endpoint, DESIGN_UI_MCP_NAME), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', [CAPABILITY_SESSION_HEADER]: sessionId, [CANVAS_UPLOAD_ID_HEADER]: uploadId, [CANVAS_UPLOAD_OFFSET_HEADER]: String(offset) },
    body: chunk,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  })
  if (!response.ok) {
    const message = response.status === 413 ? '上传分块超过大小限制（HTTP 413）'
      : response.status === 400 ? '上传凭证已失效或分块顺序不正确，请重新上传（HTTP 400）'
        : '媒体上传失败（HTTP ' + response.status + '）'
    await response.body?.cancel()
    throw new Error(message)
  }
  const result = await response.json() as { receivedBytes?: unknown }
  if (result?.receivedBytes !== offset + chunk.size) throw new Error('上传进度确认不一致，请重新上传')
}

export interface DesignListeners {
  featuresChanged?(value: DesignFeatures): void
  canvasChanged?(value: CanvasChangedNotification): void
  canvasActivity?(value: CanvasActivityNotification): void
  juryChanged?(value: CanvasJuryResult): void
  stateChanged?(value: { sessionId: string; design: DesignTaskState }): void
  /** 通知流断开后重新接上：断开期间 Agent 对画布、设计状态的改动没有推过来，要重新读 */
  resync?(): void
}

/** 订阅设计能力推来的画布改动、评审结果与设计状态；返回取消函数 */
export function onDesignNotification(listeners: DesignListeners): () => void {
  return onCapabilityNotification(DESIGN_UI_MCP_NAME, (method, params) => {
    if (method === DESIGN_FEATURES_CHANGED) listeners.featuresChanged?.(params.features as DesignFeatures)
    if (method === DESIGN_CANVAS_CHANGED) listeners.canvasChanged?.(params as unknown as CanvasChangedNotification)
    else if (method === DESIGN_CANVAS_ACTIVITY) listeners.canvasActivity?.(params as unknown as CanvasActivityNotification)
    else if (method === DESIGN_JURY_CHANGED) listeners.juryChanged?.(params as unknown as CanvasJuryResult)
    else if (method === DESIGN_STATE_CHANGED) listeners.stateChanged?.(params as unknown as { sessionId: string; design: DesignTaskState })
  }, listeners.resync ? { resync: () => listeners.resync?.() } : {})
}
