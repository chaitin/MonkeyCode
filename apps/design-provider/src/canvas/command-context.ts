/**
 * [INPUT]: 依赖 runtime 注入的操作身份、观察者、已核验上传引用和画布修订。
 * [OUTPUT]: 提供异步身份、同步提交版本检查和未提交冲突分类。
 * [POS]: UI 命令和画布提交之间的边界；Agent 写入仍推进同一持久版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { RequestError } from '@agentclientprotocol/sdk'
export interface CanvasCommandContext { operationId: string; sessionId: string; observer?: string; remote?: boolean; uploads?: Record<string, { path: string; size: number; purpose: 'design-import' | 'design-export' }>; expectedRevision?: number; expectedStateRevision?: number; committedRevision?: number }
export const canvasCommandContext = new AsyncLocalStorage<CanvasCommandContext>()
export function checkCanvasRevision(revision: number): void {
  const context = canvasCommandContext.getStore()
  if (context?.expectedRevision !== undefined && context.expectedRevision !== revision) throw RequestError.invalidParams({ reason: 'canvas_revision_conflict', revision })
}
export function committedCanvasRevision(revision: number): void {
  const context = canvasCommandContext.getStore()
  if (context) context.committedRevision = revision
  if (context?.expectedRevision !== undefined) context.expectedRevision = revision
}
/** 只把尚未提交的版本冲突标为确定失败；多步骤部分写入仍须保留未知结果。 */
export function uncommittedRevisionConflict(error: unknown): { reason: string; revision: number } | undefined {
  const context = canvasCommandContext.getStore()
  if (!context || context.committedRevision !== undefined || !(error instanceof RequestError)) return undefined
  const data = error.data as { reason?: unknown; revision?: unknown } | undefined
  if ((data?.reason === 'canvas_revision_conflict' || data?.reason === 'design_state_revision_conflict') && Number.isSafeInteger(data.revision)) return { reason: data.reason, revision: Number(data.revision) }
  return undefined
}
