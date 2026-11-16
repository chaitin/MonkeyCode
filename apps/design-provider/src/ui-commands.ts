/**
 * [INPUT]: 依赖既有 UI 工具实现、画布版本和 runtime 操作元数据。
 * [OUTPUT]: 内部持久命令的小回执；完整画布由控制端补读。
 * [POS]: 命令 MCP 适配器；不重新实现设计业务，也不自动重试副作用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { structuredResult, type ToolHandler } from '@monkeyai/capability-kit'
import { canvasCommandContext, type CanvasCommandContext } from './canvas/command-context.ts'
import type { DesignCanvasService } from './canvas/service.ts'
import { DESIGN_REMOTE_POLICY, DESIGN_COMMAND_PROGRESS } from '@monkeyai/protocol'
async function resolveImages(canvas: DesignCanvasService, sessionId: string, value: unknown): Promise<unknown> {
  if (Array.isArray(value)) { const out: unknown[] = []; for (const item of value) out.push(await resolveImages(canvas, sessionId, item)); return out }
  if (!record(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) out[key] = await resolveImages(canvas, sessionId, item)
  if (typeof out.imageUploadId === 'string') { if (out.dataUrl !== undefined) throw new Error('invalid_canvas_media_source'); out.dataUrl = await canvas.consumeImageUpload(sessionId, out.imageUploadId); delete out.imageUploadId }
  return out
}
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
export function designCommands(call: ToolHandler, canvas: DesignCanvasService, notify?: (method: string, params: Record<string, unknown>) => void): ToolHandler {
  return async (name, args, context) => {
    const meta = context.meta?.monkeyaiOperation
    if (!record(meta) || typeof meta.operationId !== 'string' || !/^[a-f0-9-]{36}$/.test(meta.operationId) || meta.sessionId !== args.sessionId || DESIGN_REMOTE_POLICY.tools[name]?.mode !== 'operation') throw new Error('invalid_capability_operation')
    if (name === 'canvas_export_upload' && args.action === 'append') throw new Error('binary_upload_required')
    const command = meta as unknown as CanvasCommandContext
    // 长任务只在开始时比较版本，最终写回由既有目标快照合并规则保护。
    const long = ['canvas_generate_media', 'canvas_resume_media', 'canvas_media', 'canvas_html_image_media'].includes(name)
    if (command.expectedRevision !== undefined) {
      const current = (await canvas.get(command.sessionId, true)).document.revision ?? 0
      if (current !== command.expectedRevision) return { ...structuredResult({ reason: 'canvas_revision_conflict', revision: current }), isError: true }
    }
    if (command.expectedStateRevision !== undefined) {
      const state = await call('design_state', { sessionId: command.sessionId }, context)
      if (state.isError) return state
      const value = state.structuredContent?.result as { revision?: number } | undefined
      if ((value?.revision ?? 0) !== command.expectedStateRevision) return { ...structuredResult({ reason: 'design_state_revision_conflict', revision: value?.revision ?? 0 }), isError: true }
    }
    const result = await canvasCommandContext.run({ ...command, ...(long ? { expectedRevision: undefined } : {}) }, async () => call(name, await resolveImages(canvas, command.sessionId, args) as Record<string, unknown>, { ...context, progress: async (progress, total, message) => {
      notify?.(DESIGN_COMMAND_PROGRESS, { sessionId: command.sessionId, operationId: command.operationId, tool: name, progress, total, message })
      await context.progress(progress, total, message)
    } }))
    if (result.isError) return result
    const value = result.structuredContent?.result
    if (!record(value) || !record(value.document)) return structuredResult({ value })
    const { document, ...rest } = value
    return structuredResult({ value: rest, canvas: true, revision: document.revision ?? 0 })
  }
}
