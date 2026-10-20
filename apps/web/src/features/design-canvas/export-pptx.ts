import type { HtmlCanvasNode } from '@monkeyai/protocol'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { designCall } from '@/services/design'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { exportSlideDeckInBrowser, type PptxExportMode, type PptxExportProgress } from './browser-export-pptx'

export type { PptxExportMode, PptxExportProgress } from './browser-export-pptx'

export const canExportSlideDeck = true
export const DELIVERY_PPTX = 'presentation.pptx'

const REASONS: Record<string, string> = {
  not_a_slide_deck: '当前不是演示文稿，无法导出 PPTX',
  pptx_slide_not_committed: '还有页面未提交。等页面生成完成后再导出。',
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
  const fileName = `${(input.title || 'presentation').replace(/[\\/:*?"<>|\0]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'presentation'}.pptx`
  const workspacePath = DELIVERY_PPTX
  if (input.mode === 'image') return { ...await exportSlideDeckInBrowser({ ...input, fileName }), workspacePath }
  if (host.kind !== 'electron' || typeof host.exportSlideDeck !== 'function') {
    throw new Error('pptx_layout_validation_unavailable')
  }
  const accountId = useAuth.getState().account?.id
  if (!accountId) throw new Error('account_unavailable')
  const prepared = await designCall<{ manifestPath: string; outputPath: string; slideCount: number }>('canvas_prepare_pptx', { sessionId: input.sessionId })
  input.onProgress?.({ phase: input.reuseExisting && input.saveDialog === false ? 'preparing' : 'validating', completed: 0, total: prepared.slideCount })
  const saved = await host.exportSlideDeck({ accountId, sessionId: input.sessionId }, {
    manifestPath: prepared.manifestPath,
    outputPath: prepared.outputPath,
    fileName,
    ...(input.saveDialog === false ? { saveDialog: false } : {}),
    ...(input.reuseExisting ? { reuseExisting: true } : {}),
  })
  if (!saved.validation) throw new Error('pptx_layout_validation_unavailable')
  return { saved: saved.saved, slideCount: saved.slideCount, workspacePath, validation: saved.validation, validationAccepted: saved.validationAccepted }
}
