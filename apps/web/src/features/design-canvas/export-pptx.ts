/**
 * [INPUT]: 依赖设计 MCP 准备清单、宿主导出与保存接口、窗口语言、账号状态及浏览器图片版导出器。
 * [OUTPUT]: 提供 PPTX 导出、已有交付文件下载、错误文案及导出类型与常量。新校对报告携带发起窗口的语言。
 * [POS]: 画布的 PPTX 操作边界；可编辑版交给执行端宿主校验，图片版交给浏览器生成，下载只保存已有文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next, { type i18n } from 'i18next'
import { isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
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

const exportReasons: Record<string, string> = {
  slide_indexes_must_be_contiguous: 'invalid_pptx_slide_order',
  pptx_render_timeout: 'renderTimeout',
  pptx_render_unavailable: 'renderUnavailable',
  pptx_svg_render_failed: 'renderUnavailable',
  invalid_pptx_zip: 'invalidOutput',
  invalid_pptx_directory: 'invalidOutput',
  invalid_pptx_slide: 'invalidOutput',
  invalid_pptx_result: 'invalidOutput',
  editable_export_empty: 'invalidOutput',
  pptx_slide_count_mismatch: 'invalidOutput',
  pptx_native_chart_count_mismatch: 'chartIncomplete',
  pptx_chart_workbook_count_mismatch: 'chartIncomplete',
  editable_export_engine_unavailable: 'editableEngine',
  editable_export_chart_hook_unavailable: 'editableEngine',
  editable_export_table_layout_hook_unavailable: 'editableEngine',
  editable_export_text_layout_hook_unavailable: 'editableEngine',
}

export function pptxDownloadError(error: unknown, locale: i18n): string {
  const message = errorMessage(error)
  if (message === 'file_unavailable') return locale.t('pptx.errors.file_unavailable')
  return pptxExportError(error, locale)
}

export function pptxExportError(error: unknown, locale: i18n): string {
  const message = errorMessage(error)
  const issue = /\bslide_([1-9]\d*)_(text_outside_canvas|unsafe_text_fit|lost_editable_text|has_no_editable_text|unavailable_slide_image|has_unavailable_image)\b/.exec(message)
  if (issue) {
    const reason = issue[2] === 'has_unavailable_image' ? 'unavailable_slide_image' : issue[2]
    return locale.t(`pptx.errors.${reason}`, { page: Number(issue[1]) })
  }
  const [reason, detail] = message.split(':').map(part => part.trim())
  if ((reason === 'pptx_slide_render_failed' || reason === 'pptx_slide_preview_unavailable') && detail && /^[1-9]\d*$/.test(detail)) {
    return locale.t(reason === 'pptx_slide_render_failed' ? 'pptx.errors.renderPage' : 'pptx.errors.previewPage', { page: Number(detail) })
  }
  if (reason && reason !== 'file_unavailable' && /^[a-z][a-z_]+$/.test(reason)) {
    const key = `pptx.errors.${Object.hasOwn(exportReasons, reason) ? exportReasons[reason] : reason}`
    if (locale.exists(key)) return locale.t(key)
  }
  return message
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
  const reportLanguage = isDesktopLocale(i18next.language) ? { language: i18next.language } : {}
  if (windowTarget()?.transport === 'relay') {
    input.onProgress?.({ phase: 'validating', completed: 0, total: input.nodes.length })
    const result = await designCall<{ saved: boolean; slideCount: number; workspacePath: string; validation?: SlideDeckValidation; validationAccepted?: boolean }>('canvas_export_pptx', { sessionId: input.sessionId, reuseExisting: input.reuseExisting === true, ...reportLanguage })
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
    ...reportLanguage,
    ...(input.saveDialog === false ? { saveDialog: false } : {}),
    ...(input.reuseExisting ? { reuseExisting: true } : {}),
  }
  const saved = await host.exportSlideDeck(scope, request)
  if (!saved.validation) throw new Error('pptx_layout_validation_unavailable')
  return { saved: saved.saved, slideCount: saved.slideCount, workspacePath, validation: saved.validation, validationAccepted: saved.validationAccepted }
}
