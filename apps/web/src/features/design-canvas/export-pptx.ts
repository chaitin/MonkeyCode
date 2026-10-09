import type { HtmlCanvasNode } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { designCall } from '@/services/design'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { exportSlideDeckInBrowser, type PptxExportMode, type PptxExportProgress } from './browser-export-pptx'

export type { PptxExportMode, PptxExportProgress } from './browser-export-pptx'

export const canExportSlideDeck = true

const REASONS: Record<string, string> = {
  not_a_slide_deck: '当前不是演示文稿，无法导出 PPTX',
  pptx_slide_not_committed: '还有页面未提交。等页面生成完成后再导出。',
  invalid_pptx_slide_order: '页码不连续，无法导出 PPTX',
  account_unavailable: '请先登录后再导出 PPTX',
  pptx_export_unavailable: '当前环境无法导出 PPTX',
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
  onProgress?: (progress: PptxExportProgress) => void
}): Promise<{ saved: boolean; slideCount: number }> {
  const fileName = `${(input.title || 'presentation').replace(/[\\/:*?"<>|\0]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'presentation'}.pptx`
  if (input.mode === 'image' || host.kind !== 'electron' || typeof host.exportSlideDeck !== 'function') return exportSlideDeckInBrowser({ ...input, fileName })
  const accountId = useAuth.getState().account?.id
  if (!accountId) throw new Error('account_unavailable')
  const prepared = await designCall<{ manifestPath: string; outputPath: string; slideCount: number }>('canvas_prepare_pptx', { sessionId: input.sessionId })
  try {
    const saved = await host.exportSlideDeck({ accountId, sessionId: input.sessionId }, {
      manifestPath: prepared.manifestPath,
      outputPath: prepared.outputPath,
      fileName,
    })
    return { saved: saved.saved, slideCount: saved.slideCount }
  } catch {
    // 开发时主进程或 preload 可能仍是旧版本；原生导出不可用时直接在页面内完成导出。
    return exportSlideDeckInBrowser({ ...input, fileName })
  }
}
