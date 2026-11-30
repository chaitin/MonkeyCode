/**
 * [INPUT]: 依赖窗口设备目标、能力调用、持久操作恢复与设计通知契约。
 * [OUTPUT]: 依照设备公布的清单提供设计工具调用、远程媒体槽位与本机二进制分块上传与画布、评审、会话和图片功能状态订阅。
 * 媒体分块上传保留 HTTP 状态、取消和超时原因，兼容 Chromium 108。
 * [POS]: 设计界面到 MCP 的边界；按连接协商路由读取与持久命令，补读成功后消费回执，隔离连接代次与操作进度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CAPABILITY_INVOKE_METHOD, DESIGN_REMOTE_POLICY, DESIGN_COMMAND_PROGRESS, type CanvasDocument, type CapabilityWriteReceipt, CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, CAPABILITY_SESSION_HEADER, runtimeCapabilityUrl, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_ACTIVITY, DESIGN_JURY_CHANGED, DESIGN_STATE_CHANGED, DESIGN_UI_MCP_NAME, ErrorCode, type CanvasChangedNotification, type CanvasActivityNotification, type CanvasJuryResult, type DesignTaskState } from '@monkeyai/protocol'
import { callCapability, onCapabilityNotification, type CallOptions } from '@/services/capabilities'
import { host, windowTarget } from '@/services/host'
import { MediaExportError } from '@/shared/media-export-error'
import { runtimeFetch } from '@/services/host/runtime-fetch'
import { connect } from '@/services/acp'
import { requestWithRecovery, acknowledgeOperation, recoverOperation } from '@/services/acp/operations'
import { clientCapabilityWrites } from '@/services/acp/capability-writes'
import { clientUploads } from '@/services/acp/uploads'
import { uploadDesignImages } from './upload-images'
import { remoteDesignAvailable, requireDesignTool } from './availability'
export { remoteDesignAvailable, useDesignAvailable } from './availability'
import { DESIGN_FEATURES_CHANGED, type DesignFeatures } from '@monkeyai/protocol'

// 设计能力的界面接口（docs/RUNTIME-ARCHITECTURE.md 4.6）：画布、媒体、设计目录与设计状态经 runtime 的 /cap
// 调设计能力（apps/design-provider）的 MCP 服务 monkeyai-design，参数与原来的 _monkeyai/design/* 方法同形。

/** 媒体处理（消除背景、分层、超分）由生图模型决定要多久；分层有进度时从最近一次进度重新计时 */
export const DESIGN_MEDIA_TIMEOUT_MS = 10 * 60_000

const revisions = new Map<string, number>()
const stateRevisions = new Map<string, number>()
let connectionGeneration = 0
clientCapabilityWrites.subscribe(() => {
  if (!clientCapabilityWrites.available()) { connectionGeneration++; revisions.clear(); stateRevisions.clear() }
})
function rememberCanvas(value: unknown, sessionId: unknown): void {
  const document = (value as { document?: CanvasDocument } | null)?.document
  if (typeof sessionId === 'string' && document?.revision !== undefined && document.revision >= (revisions.get(sessionId) ?? 0)) revisions.set(sessionId, document.revision)
}
function rememberState(value: unknown, sessionId: unknown): void {
  const revision = (value as { revision?: number } | null)?.revision ?? 0
  if (typeof sessionId === 'string' && Number.isSafeInteger(revision) && revision >= (stateRevisions.get(sessionId) ?? 0)) stateRevisions.set(sessionId, revision)
}
export async function designCall<T>(tool: string, args: Record<string, unknown>, options?: CallOptions): Promise<T> {
  const generation = connectionGeneration
  const checkConnection = () => { if (generation !== connectionGeneration) throw new Error(ErrorCode.deviceTargetChanged) }
  const remote = windowTarget()?.transport === 'relay'
  const policy = DESIGN_REMOTE_POLICY.tools[tool]
  requireDesignTool(tool)
  if (policy?.mode !== 'operation' || !clientCapabilityWrites.available()) {
    const value = await callCapability<T>(DESIGN_UI_MCP_NAME, tool, args, options).catch((error: unknown) => {
      if (remote && error instanceof Error && error.message.includes(ErrorCode.remoteHostUnsupported)) void clientCapabilityWrites.refresh()
      throw error
    })
    checkConnection()
    rememberCanvas(value, args.sessionId)
    if (tool === 'design_state') rememberState(value, args.sessionId)
    return value
  }
  const agent = await connect()
  checkConnection()
  const { sessionId, expectedRevision, expectedStateRevision, ...originalArguments } = args
  let observed = policy.revision === 'canvas' ? expectedRevision ?? (typeof sessionId === 'string' ? revisions.get(sessionId) : undefined) : undefined
  if (policy.revision === 'canvas' && observed === undefined) {
    const snapshot = await callCapability<{ document: CanvasDocument }>(DESIGN_UI_MCP_NAME, 'canvas_get', { sessionId })
    checkConnection()
    observed = snapshot.document.revision ?? 0
  }
  let stateRevision = policy.revision === 'state' ? expectedStateRevision ?? (typeof sessionId === 'string' ? stateRevisions.get(sessionId) : undefined) : undefined
  if (policy.revision === 'state' && stateRevision === undefined) {
    const state = await callCapability<DesignTaskState>(DESIGN_UI_MCP_NAME, 'design_state', { sessionId })
    checkConnection()
    stateRevision = state.revision ?? 0
  }
  // 上传期间可能收到其他客户端的改动；本次编辑仍携带上传开始前观察到的版本。
  const uploads: { dispose(): Promise<void> }[] = []
  let arguments_ = originalArguments
  try {
    if (remote && typeof sessionId === 'string') arguments_ = await uploadDesignImages(originalArguments, async (blob, format) => {
      checkConnection()
      const upload = await clientUploads.uploadBlob(agent, sessionId, blob, `image.${format}`, 'design-import', new AbortController().signal)
      uploads.push(upload); checkConnection()
      return upload.uploadId
    })
    checkConnection()
  } catch (error) { await Promise.allSettled(uploads.map(upload => upload.dispose())); throw error }
  let operationId: string | undefined
  const unsubscribe = options?.onprogress ? onCapabilityNotification(DESIGN_UI_MCP_NAME, (method, event) => {
    if (generation !== connectionGeneration || !operationId || event.operationId !== operationId || method !== DESIGN_COMMAND_PROGRESS || event.sessionId !== sessionId || event.tool !== tool || typeof event.progress !== 'number') return
    options.onprogress?.({ progress: event.progress, ...(typeof event.total === 'number' ? { total: event.total } : {}), ...(typeof event.message === 'string' ? { message: event.message } : {}) })
  }) : () => {}
  let receipt: CapabilityWriteReceipt
  let keepUploads = false
  try { receipt = await requestWithRecovery<CapabilityWriteReceipt>(agent, CAPABILITY_INVOKE_METHOD, { server: DESIGN_UI_MCP_NAME, tool, sessionId, arguments: arguments_, ...(observed === undefined ? {} : { expectedRevision: observed }), ...(stateRevision === undefined ? {} : { expectedStateRevision: stateRevision }) }, undefined, id => { operationId = id }) } catch (error) { keepUploads = error instanceof Error && /^(outcome_unknown|operation_pending|device_target_changed)$/.test(error.message); throw error } finally { unsubscribe(); if (!keepUploads) await Promise.allSettled(uploads.map(upload => upload.dispose())) }
  let result: T
  try {
    checkConnection()
    if (!receipt.value.canvas) {
      if (tool === 'design_style_decision' || tool === 'design_system_set') rememberState(receipt.value.value, sessionId)
      result = receipt.value.value as T
    } else {
      const canvas = await callCapability<{ document: CanvasDocument }>(DESIGN_UI_MCP_NAME, 'canvas_get', { sessionId })
      checkConnection()
      rememberCanvas(canvas, sessionId)
      result = { ...(receipt.value.value as object), document: canvas.document, commandRevision: receipt.value.revision } as T
    }
  } catch (error) {
    // 已完成的命令仍保留回执；补读失败只能恢复视图，不能再次创建或生成。
    await recoverOperation(receipt)
    throw error
  }
  await acknowledgeOperation(receipt)
  checkConnection()
  return result
}

/** 文件字节不进入 MCP JSON；回执丢失时先查询偏移，只重发确认未写入的分块。 */
export async function designUploadChunk(sessionId: string, uploadId: string, offset: number, chunk: Blob, signal: AbortSignal): Promise<void> {
  const generation = connectionGeneration
  const checkConnection = () => { if (generation !== connectionGeneration) throw new Error(ErrorCode.deviceTargetChanged) }
  if (windowTarget()?.transport === 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  signal.throwIfAborted()
  const endpoint = await host.getRuntimeEndpoint()
  checkConnection()
  signal.throwIfAborted()
  if (!endpoint) throw new Error(ErrorCode.runtimeUnavailable)
  const append = async (): Promise<void> => {
    const request = new AbortController()
    const cancel = () => request.abort(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => request.abort(new MediaExportError('uploadTimeout')), 60_000)
    try {
      signal.throwIfAborted()
      const response = await runtimeFetch(endpoint, runtimeCapabilityUrl(endpoint, DESIGN_UI_MCP_NAME), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', [CAPABILITY_SESSION_HEADER]: sessionId, [CANVAS_UPLOAD_ID_HEADER]: uploadId, [CANVAS_UPLOAD_OFFSET_HEADER]: String(offset) },
        body: chunk,
        signal: request.signal,
      })
      if (!response.ok) {
        const reason = response.status === 413 ? 'uploadPartTooLarge' : response.status === 400 ? 'uploadRejected' : 'uploadHttp'
        await response.body?.cancel()
        throw new MediaExportError(reason, { status: response.status })
      }
      const result = await response.json() as { receivedBytes?: unknown }
      if (result?.receivedBytes !== offset + chunk.size) throw new MediaExportError('uploadProgress')
    } catch (error) {
      if (request.signal.aborted) throw request.signal.reason
      if (error instanceof SyntaxError) throw new MediaExportError('uploadProgress')
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
  }
  try { await append() } catch (error) {
    checkConnection()
    if (!clientCapabilityWrites.available() || signal.aborted) throw error
    let state: { receivedBytes: number }
    try { state = await designCall('canvas_upload_status', { sessionId, uploadId }) } catch { throw error }
    checkConnection()
    signal.throwIfAborted()
    if (state.receivedBytes === offset + chunk.size) return
    if (state.receivedBytes !== offset) throw error
    // 只在执行端确认未追加时重发同一块；再次失败交给上层。
    await append()
  }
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
  const listen = () => onCapabilityNotification(DESIGN_UI_MCP_NAME, (method, params) => {
    if (method === DESIGN_CANVAS_CHANGED) rememberCanvas(params, params.sessionId)
    if (method === DESIGN_FEATURES_CHANGED) listeners.featuresChanged?.(params.features as DesignFeatures)
    if (method === DESIGN_CANVAS_CHANGED) listeners.canvasChanged?.(params as unknown as CanvasChangedNotification)
    else if (method === DESIGN_CANVAS_ACTIVITY) listeners.canvasActivity?.(params as unknown as CanvasActivityNotification)
    else if (method === DESIGN_JURY_CHANGED) listeners.juryChanged?.(params as unknown as CanvasJuryResult)
    else if (method === DESIGN_STATE_CHANGED) { rememberState(params.design, params.sessionId); listeners.stateChanged?.(params as unknown as { sessionId: string; design: DesignTaskState }) }
  }, listeners.resync ? { resync: () => listeners.resync?.() } : {})
  if (windowTarget()?.transport !== 'relay') return listen()
  let stop: (() => void) | undefined
  const sync = () => {
    if (clientCapabilityWrites.catalogAvailable()) stop ??= listen()
    else { stop?.(); stop = undefined }
  }
  const unsubscribe = clientCapabilityWrites.subscribe(sync)
  sync()
  return () => { unsubscribe(); stop?.() }
}

/** 远程媒体复用同一上传协调器；本机返回空值继续既有提供方上传。 */
export async function uploadRemoteDesignMedia(sessionId: string, blob: Blob, format: string, purpose: 'design-import' | 'design-export', signal: AbortSignal, tool?: string) {
  if (windowTarget()?.transport !== 'relay') return null
  if (tool) requireDesignTool(tool)
  else if (!remoteDesignAvailable()) throw new Error(ErrorCode.remoteHostUnsupported)
  return clientUploads.uploadBlob(await connect(), sessionId, blob, `media.${format}`, purpose, signal)
}
