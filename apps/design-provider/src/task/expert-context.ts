// [INPUT]: 依赖可信会话身份、设计工作区和画布存储。
// [OUTPUT]: 幂等恢复画布身份，并为编码专家生成不含设计流程限制的交接说明。
// [POS]: 同任务跨专家的文件交接；不复制或重写既有设计产物。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { join } from 'node:path'
import { CanvasStore } from '../canvas/store.ts'
import { atomicWrite } from '../atomic-file.ts'
import type { DesignPayload } from '../sessions.ts'

const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const marker = (cwd: string, sessionId: string) => {
  if (!safeId.test(sessionId)) throw new Error('invalid_session_id')
  return join(cwd, '.monkeyai', 'design', 'sessions', sessionId + '.json')
}

export function existingDesignWorkspace(cwd: string, sessionId: string, payload: DesignPayload): DesignPayload | undefined {
  let saved: DesignPayload = payload
  if (!saved.canvasId) {
    try { saved = JSON.parse(readFileSync(marker(cwd, sessionId), 'utf8')) as DesignPayload }
    catch (error) { if (missing(error)) return undefined; throw error }
  }
  if (!saved.canvasId || !safeId.test(saved.canvasId) || saved.localDesignPath !== '.monkeyai/design/' + saved.canvasId) throw new Error('invalid_design_workspace')
  new CanvasStore().get({ workspace: cwd, canvasId: saved.canvasId })
  const context = JSON.parse(readFileSync(join(cwd, saved.localDesignPath, 'design-context.json'), 'utf8')) as Record<string, unknown>
  if (context.designSessionId !== sessionId || context.canvasId !== saved.canvasId) throw new Error('design_workspace_owner_mismatch')
  return { ...payload, ...saved, profile: payload.profile, canvasId: saved.canvasId, localDesignPath: saved.localDesignPath }
}

export function rememberDesignWorkspace(cwd: string, sessionId: string, payload: DesignPayload): void {
  ensureImplementationContext(cwd, payload)
  const path = marker(cwd, sessionId)
  mkdirSync(dirname(path), { recursive: true })
  if (lstatSync(dirname(path)).isSymbolicLink()) throw new Error('invalid_design_workspace')
  atomicWrite(path, JSON.stringify(payload) + '\n')
}

export function ensureImplementationContext(cwd: string, payload: DesignPayload): void {
  if (!payload.canvasId || payload.localDesignPath !== '.monkeyai/design/' + payload.canvasId || !safeId.test(payload.canvasId)) return
  new CanvasStore().get({ workspace: cwd, canvasId: payload.canvasId })
  const path = join(cwd, payload.localDesignPath, 'IMPLEMENTATION_CONTEXT.md')
  try { readFileSync(path, 'utf8'); return } catch (error) { if (!missing(error)) throw error }
  atomicWrite(path, '# Existing design workspace\n\n'
    + '- This canvas and its files belong to this task, independently of the executing expert.\n'
    + '- Workspace: ' + payload.localDesignPath + '. Read canvas_get_document and relevant artifact files before implementing the design.\n'
    + '- Preserve user-confirmed decisions, existing artifacts, original media, files, and running preview servers. Conversation history and design-context.json record earlier decisions; do not invent approval.\n'
    + '- Apply existing DESIGN.md contracts and selected design-system resources when implementing. Inspect the real files instead of rebuilding from memory.\n'
    + '- Design production instructions from the previous expert are not current coding workflow gates. Do not restart its discovery or approval steps merely because the executor changed.\n'
    + '- canvas.json is Host-owned. Inspect it read-only; do not edit it directly. Implement application code in the shared workspace and preserve design source artifacts unless the user asks to change them.\n')
}
