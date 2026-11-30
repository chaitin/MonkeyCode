/**
 * [INPUT]: 依赖已授权渲染、字体、工作区导出回调与报告语言、共享取消预算及图片错误契约。
 * [OUTPUT]: 提供 render_html 和可选字体/PPTX 工具；图片组件错误按 UI 信封完整传递。
 * [POS]: 设计进程访问桌面渲染的边界，不暴露 worker 通用调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import { isDesktopLocale, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import type { CapabilityManifest } from '@monkeyai/protocol'
import { createPreviewTask, previewError, type PreviewTask, createPreviewTrace, type PreviewTrace, startLoopbackMcp, statelessMcp, structuredResult, type CapabilityProvider, type LoopbackMcp } from '@monkeyai/capability-kit'

// 渲染能力 monkeyai-render（docs/RUNTIME-ARCHITECTURE.md 第 4.1、6 节）：默认用隐藏窗口截图，可显式选择独立无头浏览器备用通道。
// 给设计能力做视觉检查用，不进引擎配置（agent: false），经 runtime 的 /cap 转发调用。

export const RENDER_MCP_NAME = 'monkeyai-render'
const TOOLS: Tool[] = [{
  name: 'render_html',
  description: 'Render one HTML page in an isolated desktop window (default) or an independent headless Chrome/Edge browser (backend=browser), and return an image data URL (JPEG for opaque output, PNG when transparency is present). Inline every asset first; the page cannot load workspace files, and remote resources that do not arrive within the render deadline are left out.',
  inputSchema: { type: 'object' as const, properties: { backend: { type: 'string', enum: ['desktop', 'browser'] }, request_id: { type: 'string', pattern: '^[0-9a-f-]{36}$' }, session_id: { type: 'string' }, path: { type: 'string' }, html: { type: 'string' }, width: { type: 'integer', minimum: 64, maximum: 16384 }, height: { type: 'integer', minimum: 64, maximum: 16384 } }, required: ['session_id', 'path', 'html', 'width', 'height'], additionalProperties: false },
}]
const EXPORT_TOOLS: Tool[] = [
  { name: 'export_pptx', description: '在当前执行端工作区生成并校验 PPTX，不显示保存框', inputSchema: { type: 'object', properties: { session_id: { type: 'string' }, manifestPath: { type: 'string' }, outputPath: { const: 'presentation.pptx' }, reuseExisting: { type: 'boolean' }, language: { type: 'string' } }, required: ['session_id', 'manifestPath', 'outputPath'] } },
  { name: 'list_fonts', description: '读取执行端字体', inputSchema: { type: 'object', properties: {} } },
]
/** 能力调用方的临时文档归属；窗口 ID 都是正数 */
const RENDER_OWNER = -1
/** 同时渲染的上限：每次渲染都是一个隐藏窗口（整个渲染进程），评审循环重试时不能无限制堆起来 */
const MAX_CONCURRENT_RENDERS = 2
// 必须先于设计端 60 秒调用期限结束；排队也计入总预算。
const RENDER_TIMEOUT_MS = 50_000
const QUEUE_TIMEOUT_MS = 20_000
// A 20 MiB source image expands to roughly 26.7 MiB when inlined as base64.
// Keep enough room for the surrounding HTML and MCP JSON without allowing
// unbounded local allocations across concurrent hidden-window renders.
const MAX_RENDER_REQUEST_BYTES = 32 * 1024 * 1024

export interface RenderOptions {
  version: string
  exportPptx?(sessionId: string, request: { manifestPath: string; outputPath: string; fileName: string; saveDialog: false; reuseExisting: boolean; language?: DesktopLocale }): Promise<unknown>
  fonts?(): Promise<string[]>
  log?: (line: string) => void
  /** 当前账号；渲染用它的预览分区 */
  accountId(): string | null
  render(ownerId: number, scope: { accountId: string; sessionId: string }, path: string, html: string, width: number, height: number, requestId?: string, signal?: AbortSignal, backend?: 'desktop' | 'browser'): Promise<string>
}

export function renderCapability(options: RenderOptions): CapabilityProvider & { start(): Promise<void>; close(): Promise<void> } {
  const serviceTrace = createPreviewTrace(randomUUID(), 'desktop-service', options.log)
  const bearer = randomBytes(32).toString('base64url')
  let server: LoopbackMcp | null = null
  let active = 0
  let closing = false
  const tasks = new Set<PreviewTask>()
  const waiting: { grant(): void }[] = []
  const slot = async <T>(trace: PreviewTrace, task: PreviewTask, run: () => Promise<T>): Promise<T> => {
    task.check()
    trace.event('queue', 'received', { active, waiting: waiting.length })
    if (active >= MAX_CONCURRENT_RENDERS) {
      const queue = createPreviewTask(QUEUE_TIMEOUT_MS, task.signal, 'canvas_preview_queue_timeout')
      try {
        await trace.step('queue-wait', () => new Promise<void>((resolve, reject) => {
          if (queue.signal.aborted) { reject(queue.signal.reason); return }
          const cleanup = () => queue.signal.removeEventListener('abort', aborted)
          const waiter = { grant() { cleanup(); resolve() } }
          const aborted = () => {
            const index = waiting.indexOf(waiter)
            if (index >= 0) waiting.splice(index, 1)
            cleanup()
            reject(queue.signal.reason)
          }
          waiting.push(waiter)
          queue.signal.addEventListener('abort', aborted, { once: true })
        }))
      } finally { queue.close() }
    } else active++
    trace.event('slot', 'acquired', { active, waiting: waiting.length })
    try { task.check(); return await task.run(run) }
    finally {
      // 将名额直接交给下一位，避免其恢复前新请求插入导致超过并发上限。
      const next = waiting.shift()
      if (next) next.grant()
      else active--
      trace.event('slot', 'released', { active, waiting: waiting.length })
    }
  }
  return {
    id: 'render',
    async start() {
      if (server) return
      closing = false
      server = await serviceTrace.step('service-start', () => startLoopbackMcp({
        name: RENDER_MCP_NAME,
        authenticate: token => {
          const accepted = token.length === bearer.length && timingSafeEqual(Buffer.from(token), Buffer.from(bearer))
          if (!accepted) serviceTrace.event('authentication', 'rejected')
          return accepted
        },
        maxBodyBytes: MAX_RENDER_REQUEST_BYTES,
        routes: { '/mcp/render': statelessMcp({ name: RENDER_MCP_NAME, version: options.version, tools: [...TOOLS, ...EXPORT_TOOLS.filter(tool => tool.name === 'export_pptx' ? Boolean(options.exportPptx) : Boolean(options.fonts))], call: async (name, args, context) => {
          if (name === 'list_fonts' && options.fonts) return structuredResult({ fonts: await options.fonts() })
          if (name === 'export_pptx' && options.exportPptx) {
            if (!options.accountId() || typeof args.session_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(args.session_id) || typeof args.manifestPath !== 'string' || args.outputPath !== 'presentation.pptx') throw new Error('invalid_pptx_request')
            const value = await options.exportPptx(args.session_id, { manifestPath: args.manifestPath, outputPath: args.outputPath, fileName: 'presentation.pptx', saveDialog: false, reuseExisting: args.reuseExisting === true, ...(isDesktopLocale(args.language) ? { language: args.language } : {}) })
            return structuredResult(value)
          }
          const id = args?.request_id
          const requestId = typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? id : randomUUID()
          const trace = createPreviewTrace(requestId, 'desktop-service', options.log)
          trace.event('request', 'received')
          const task = createPreviewTask(RENDER_TIMEOUT_MS, context.signal)
          tasks.add(task)
          try {
            return await trace.step('request', async () => {
              if (closing) throw previewError('canvas_preview_cancelled')
              task.check()
              if (name !== 'render_html') throw new Error('unsupported_tool')
              const accountId = options.accountId()
              const { session_id: sessionId, path, html, width, height, backend } = args as Record<string, unknown>
              if (!accountId || typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId) || typeof path !== 'string' || typeof html !== 'string') throw new Error('invalid_render_request')
              if (![width, height].every(value => Number.isInteger(value) && (value as number) >= 64 && (value as number) <= 16_384)) throw new Error('invalid_preview_bounds')
              if (backend !== undefined && backend !== 'desktop' && backend !== 'browser') throw new Error('invalid_render_request')
              trace.event('request', 'metadata', { backend: backend as string ?? 'desktop', width: width as number, height: height as number, html_bytes: Buffer.byteLength(html) })
              return structuredResult({ data_url: await slot(trace, task, () => trace.step('render-window', () => options.render(RENDER_OWNER, { accountId, sessionId }, path, html, width as number, height as number, requestId, task.signal, backend as 'desktop' | 'browser' | undefined))) })
            })
          } catch (error) {
            const failure = imageCapabilityFailure(error)
            if (failure) return { ...structuredResult(failure), isError: true }
            throw error
          } finally { tasks.delete(task); task.close(); trace.close() }
        } }) },
      }))
    },
    manifest(): CapabilityManifest | null {
      if (!server || !options.accountId()) return null
      return { schema_version: 1, kind: 'capability', id: 'render', version: options.version, provides: { mcp: [{ name: RENDER_MCP_NAME, url: server.url('/mcp/render'), headers: { Authorization: 'Bearer ' + bearer }, agent: false, tools: [...TOOLS, ...EXPORT_TOOLS.filter(tool => tool.name === 'export_pptx' ? Boolean(options.exportPptx) : Boolean(options.fonts))].map(tool => tool.name) }] } }
    },
    async close() {
      closing = true
      serviceTrace.event('service-close', 'start', { active, waiting: waiting.length })
      for (const task of tasks) task.cancel()
      try { await server?.close(); server = null; serviceTrace.event('service-close', 'done', { active, waiting: waiting.length }) }
      finally { serviceTrace.close() }
    },
  }
}
