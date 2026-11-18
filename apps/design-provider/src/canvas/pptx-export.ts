/**
 * [INPUT]: 当前会话画布、工作区和执行端已有 PPTX 导出回调。
 * [OUTPUT]: 仅在执行端完成且文件存在时返回工作流导出成功回执。
 * [POS]: PPT workflow 与桌面导出的内部连接；不接受模型自报会话或输出路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DesignSessions } from '../sessions.ts'
import type { DesignCanvasService } from './service.ts'

export async function exportWorkflowPptx(
  sessionId: string,
  canvas: DesignCanvasService,
  sessions: DesignSessions,
  exportPptx: (request: { session_id: string; manifestPath: string; outputPath: string; reuseExisting: boolean }) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  const prepared = await canvas.preparePptxExport(sessionId)
  const value = await exportPptx({ session_id: sessionId, manifestPath: prepared.manifestPath, outputPath: prepared.outputPath, reuseExisting: false })
  const result = value as { workspacePath?: unknown; slideCount?: unknown; validation?: unknown } | null
  if (result?.workspacePath !== 'presentation.pptx' || result.slideCount !== prepared.slideCount) throw new Error('invalid_pptx_export_result')
  const workspace = await realpath((await sessions.context(sessionId)).cwd)
  const output = await realpath(join(workspace, 'presentation.pptx'))
  const file = await stat(output)
  if (dirname(output) !== workspace || !file.isFile() || file.size === 0) throw new Error('invalid_pptx_export_result')
  return { exported: true, output_path: output, slide_count: prepared.slideCount, validation: result.validation ?? null }
}
