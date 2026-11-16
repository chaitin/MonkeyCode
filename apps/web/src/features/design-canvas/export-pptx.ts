/**
 * [INPUT]: 依赖设计 MCP 准备清单、宿主导出与保存接口、账号状态及浏览器图片版导出器。
 * [OUTPUT]: 提供 PPTX 导出、已有交付文件下载、错误文案及导出类型与常量。
 * [POS]: 画布的 PPTX 操作边界；可编辑版交给执行端宿主校验，图片版交给浏览器生成，下载只保存已有文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HtmlCanvasNode } from '@monkeyai/protocol'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'
import { host, windowTarget } from '@/services/host'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { designCall } from '@/services/design'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { exportSlideDeckInBrowser, type PptxExportMode, type PptxExportProgress } from './browser-export-pptx'

export type { PptxExportMode, PptxExportProgress } from './browser-export-pptx'

export const canExportSlideDeck = true
export const DELIVERY_PPTX = 'presentation.pptx'

const pptxFileName = (title?: string) => `${(title || 'presentation').replace(/[\\/:*?"<>|\0]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'presentation'}.pptx`

export async function downloadSlideDeck(input: { sessionId: string; title?: string }): Promise<{ saved: boolean; path?: string }> {
  if (windowTarget()?.transport === 'relay') return { saved: await clientFiles.save(await connect(), { sessionId: input.sessionId, path: DELIVERY_PPTX }) }
  if (host.kind !== 'electron' || typeof host.saveSlideDeck !== 'function') throw new Error('pptx_save_unavailable')
  const accountId = useAuth.getState().account?.id
  if (!accountId) throw new Error('account_unavailable')
  return host.saveSlideDeck({ accountId, sessionId: input.sessionId }, pptxFileName(input.title))
}

export function pptxDownloadError(error: unknown): string {
  const message = errorMessage(error)
  if (message === 'file_unavailable') return '尚未生成可下载的 PPTX，请先打开预览或完成排版校对。'
  if (message === 'pptx_save_unavailable') return '当前环境无法另存 PPTX，请更新并重启桌面端后重试。'
  return REASONS[message] ?? `保存 PPTX 失败：${message}`
}

const REASONS: Record<string, string> = {
  not_a_slide_deck: '当前不是演示文稿，无法导出 PPTX',
  pptx_slide_not_committed: '还有页面尚未完成，请先完成设计任务，再预览或下载 PPT。已生成的页面可在画布中查看。',
  invalid_pptx_slide_order: '页码不连续，无法导出 PPTX',
  account_unavailable: '请先登录后再导出 PPTX',
  pptx_export_unavailable: '当前环境无法导出 PPTX',
  pptx_layout_validation_unavailable: '当前环境无法校验可编辑 PPTX，请更新并重启桌面端后重试；不会绕过检查导出。',
  pptx_validation_stale: 'PPTX 文件已变更，本次未保存。可继续预览当前文件，完成全部页面修改后再统一导出。',
  pptx_export_browser_unsupported: '当前浏览器版本不支持 PPTX 导出，请升级后重试',
  pptx_export_bundle_unavailable: 'PPTX 导出组件加载失败，请刷新后重试',
  pptx_export_engine_unavailable: 'PPTX 导出组件启动失败，请刷新后重试',
  pptx_slide_preview_unavailable: '页面预览图尚未生成，请等待页面完成后重试',
  pptx_slide_render_failed: '页面截图连续失败，请重试导出',
}

export function pptxExportError(error: unknown): string {
  const message = errorMessage(error)
  const slideIssue = /\bslide_([1-9]\d*)_(text_outside_canvas|unsafe_text_fit|lost_editable_text)\b/.exec(message)
  if (slideIssue) {
    const page = slideIssue[1]
    if (slideIssue[2] === 'text_outside_canvas') return `第 ${page} 页有文字超出页面边界，暂时无法生成可编辑 PPT。请在任务结束后点击“校对排版”，或调整该页后重试。`
    if (slideIssue[2] === 'unsafe_text_fit') return `第 ${page} 页的文字排版需要调整，暂时无法生成可编辑 PPT。请在任务结束后点击“校对排版”再重试。`
    return `第 ${page} 页的文字未能完整转换为可编辑内容，请检查该页内容后重试。`
  }
  const reason = message.split(':')[0]?.trim() ?? message
  if (reason === 'pptx_slide_render_failed') {
    const page = Number(message.split(':')[1]?.trim())
    return Number.isInteger(page) ? `第 ${page} 页截图连续失败，请重试导出` : REASONS.pptx_slide_render_failed!
  }
  return REASONS[reason] ?? REASONS[message] ?? `导出 PPTX 失败：${message}`
}

export async function exportSlideDeck(input: {
  sessionId: string
  designPath: string
  nodes: HtmlCanvasNode[]
  title?: string
  mode: PptxExportMode
  saveDialog?: boolean
  reuseExisting?: boolean
  onProgress?: (progress: PptxExportProgress) => void
}): Promise<{ saved: boolean; slideCount: number; workspacePath: string; validation?: SlideDeckValidation; validationAccepted?: boolean }> {
  const fileName = pptxFileName(input.title)
  const workspacePath = DELIVERY_PPTX
  if (input.mode === 'image') return { ...await exportSlideDeckInBrowser({ ...input, fileName }), workspacePath }
  if (windowTarget()?.transport === 'relay') {
    input.onProgress?.({ phase: 'validating', completed: 0, total: input.nodes.length })
    const result = await designCall<{ saved: boolean; slideCount: number; workspacePath: string; validation?: SlideDeckValidation; validationAccepted?: boolean }>('canvas_export_pptx', { sessionId: input.sessionId, reuseExisting: input.reuseExisting === true })
    if (!result.validation) throw new Error('pptx_layout_validation_unavailable')
    if (input.saveDialog !== false && result.validationAccepted) return { ...result, ...await downloadSlideDeck(input) }
    return result
  }
  if (host.kind !== 'electron' || typeof host.exportSlideDeck !== 'function') {
    throw new Error('pptx_layout_validation_unavailable')
  }
  const accountId = useAuth.getState().account?.id
  if (!accountId) throw new Error('account_unavailable')
  const prepared = await designCall<{ manifestPath: string; outputPath: string; slideCount: number }>('canvas_prepare_pptx', { sessionId: input.sessionId })
  input.onProgress?.({ phase: input.reuseExisting && input.saveDialog === false ? 'preparing' : 'validating', completed: 0, total: prepared.slideCount })
  const scope = { accountId, sessionId: input.sessionId }
  const request = {
    manifestPath: prepared.manifestPath,
    outputPath: prepared.outputPath,
    fileName,
    ...(input.saveDialog === false ? { saveDialog: false } : {}),
    ...(input.reuseExisting ? { reuseExisting: true } : {}),
  }
  const saved = await host.exportSlideDeck(scope, request)
  if (!saved.validation) throw new Error('pptx_layout_validation_unavailable')
  return { saved: saved.saved, slideCount: saved.slideCount, workspacePath, validation: saved.validation, validationAccepted: saved.validationAccepted }
}
