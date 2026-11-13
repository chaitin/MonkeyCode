/**
 * [INPUT]: 依赖画布服务、宿主截图与结构化图片能力错误。
 * [OUTPUT]: 提供工作区预览读取和节点截图；能力错误原样交回调用方。
 * [POS]: 设计截图的编排入口；普通合成失败保存提示，能力缺失不伪造合成结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import { createPreviewTask, createPreviewTrace, type PreviewTrace } from '@monkeyai/capability-kit'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { CanvasCompositeMode, CanvasDocument, CanvasOperation, ImageCanvasNode, SessionFilePreview } from '@monkeyai/protocol'
import type { DesignCanvasService } from '../canvas/service.ts'
import type { DesignSessions } from '../sessions.ts'
import { compositePreview } from './composite.ts'
import { errorDetail } from '../errors.ts'

// 节点截图（canvas_capture_preview）：设计能力自己读画布文件、把资源内联进 HTML，交给渲染能力 monkeyai-render 在隐藏窗口里截图。
// 以前是 runtime 广播截图请求、哪个界面先答算哪个；现在统一经桌面渲染服务，可显式选择独立浏览器备用通道。

const MAX_HTML_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** 截图边长上限；更大的节点按比例缩小再截 */
const MAX_RENDER_EDGE = 4096

export type RenderHtml = (input: { requestId: string; sessionId: string; path: string; html: string; width: number; height: number; signal?: AbortSignal; backend?: 'desktop' | 'browser' }) => Promise<string>

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }

function inside(root: string, path: string): boolean {
  const value = relative(root, path)
  return value === '' || (value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value))
}

/** 读工作区里的一个画布文件：HTML 给正文，图片给 data URL；其他一律不可用 */
export function readWorkspacePreview(cwd: string, path: string): SessionFilePreview {
  const unavailable = (reason: SessionFilePreview['reason']): SessionFilePreview => ({ path, kind: 'unavailable', reason })
  if (!path || path.includes('\0') || isAbsolute(path)) return unavailable('missing')
  const root = realpathSync(cwd)
  const requested = resolve(root, path)
  if (!inside(root, requested)) return unavailable('missing')
  let real: string
  try { real = realpathSync(requested) }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return unavailable('missing')
    throw error
  }
  if (!inside(root, real)) return unavailable('missing')
  const stat = lstatSync(real)
  if (!stat.isFile()) return unavailable('not_file')
  const extension = extname(real).toLowerCase()
  if (extension === '.html' || extension === '.htm') {
    if (stat.size > MAX_HTML_BYTES) return unavailable('too_large')
    return { path, kind: 'html', content: readFileSync(real, 'utf8') }
  }
  const type = IMAGE_TYPES[extension]
  if (!type) return unavailable('binary')
  if (stat.size > MAX_IMAGE_BYTES) return unavailable('too_large')
  return { path, kind: 'image', imageUrl: `data:${type};base64,${readFileSync(real).toString('base64')}` }
}

export async function capturePreview(input: {
  canvas: DesignCanvasService
  sessions: DesignSessions
  render: RenderHtml
  log?: (line: string) => void
  signal?: AbortSignal
  backend?: 'desktop' | 'browser'
  sessionId: string
  nodeId: string
  includeNodeIds?: string[]
  compositeMode?: CanvasCompositeMode
}): Promise<{ document: CanvasDocument; operation: CanvasOperation; previewPath?: string; outputPath?: string; compositeNode?: ImageCanvasNode; failureReason?: string }> {
  const { canvas, sessionId, nodeId, includeNodeIds } = input
  const requestId = randomUUID()
  const task = createPreviewTask(60_000, input.signal)
  const baseTrace = createPreviewTrace(requestId, 'design-capture', input.log)
  const trace: PreviewTrace = { ...baseTrace, step: (stage, run) => baseTrace.step(stage, () => task.run(run)) }
  trace.event('capture', 'received', { node_id: nodeId, layer_count: 1 + (includeNodeIds?.length ?? 0) })
  try {
    return await trace.step('capture', async () => {
      const target = await trace.step('preview-target', () => canvas.previewTarget(sessionId, nodeId, includeNodeIds, input.compositeMode))
      try {
        const { cwd } = await trace.step('session-context', () => input.sessions.context(sessionId))
        const read = async (path: string) => readWorkspacePreview(cwd, path)
        const scale = Math.min(1, MAX_RENDER_EDGE / target.width, MAX_RENDER_EDGE / target.height)
        const width = Math.max(1, Math.round(target.width * scale)), height = Math.max(1, Math.round(target.height * scale))
        const layers = target.layers?.map(layer => ({ ...layer, x: layer.x * scale, y: layer.y * scale, width: layer.width * scale, height: layer.height * scale }))
        const html = await trace.step('prepare-html', async () => {
          let html: string
          if (layers?.length) html = await compositePreview({ requestId: '', sessionId, nodeId, path: target.path, width, height, ...(target.compositeMode ? { compositeMode: target.compositeMode } : {}), layers }, read)
          else {
            const source = await read(target.path)
            if (source.kind === 'html' && typeof source.content === 'string') {
              html = await compositePreview({ requestId: '', sessionId, nodeId, path: target.path, width, height, layers: [
                { nodeId, type: 'html', path: target.path, x: 0, y: 0, width, height, zIndex: 0, contentWidth: target.contentWidth ?? target.width, contentHeight: target.contentHeight ?? target.height },
              ] }, async path => path === target.path ? source : read(path))
            }
            else if (source.kind === 'image' && source.imageUrl) html = `<!doctype html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}img{display:block;width:100%;height:100%;object-fit:fill}</style><img src="${source.imageUrl}" alt="">`
            else throw new Error(`canvas_preview_source_unavailable (${source.reason ?? source.kind}): ${target.path}`)
          }
          return html
        })
        trace.event('prepare-html', 'metadata', { width, height, html_bytes: Buffer.byteLength(html), layer_count: layers?.length ?? 1 })
        const dataUrl = await trace.step('render-request', () => input.render({ requestId, sessionId, path: target.path, html, width, height, signal: task.signal, ...(input.backend ? { backend: input.backend } : {}) }))
        return trace.step('save-preview', () => canvas.savePreview(sessionId, nodeId, dataUrl, includeNodeIds?.length ? { width: target.width, height: target.height, sourceNodeIds: [nodeId, ...includeNodeIds], compositeMode: target.compositeMode ?? 'current' } : undefined))
      } catch (error) {
        if (imageCapabilityFailure(error)) throw error
        task.check()
        if (!includeNodeIds?.length) throw error
        const structured = (error as { data?: { reason?: unknown } } | null)?.data?.reason
        const failureReason = typeof structured === 'string' ? structured : error instanceof Error && /^[a-z][a-z0-9_]+$/.test(error.message) ? error.message : 'canvas_preview_failed'
        const message = failureReason === 'canvas_preview_blank' ? '合成结果为空白，请重新合成' : `合成失败：${errorDetail(error)}\n路径：${target.path}`
        const failed = await trace.step('save-composite-failure', () => canvas.saveCompositeFailure(sessionId, { width: target.width, height: target.height, sourceNodeIds: [nodeId, ...includeNodeIds], compositeMode: target.compositeMode ?? 'current', message }))
        return { ...failed, failureReason }
      }
    })
  } finally { task.close(); trace.close() }
}
