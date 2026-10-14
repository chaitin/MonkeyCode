import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { CapabilityManifest } from '@monkeyai/protocol'
import { startLoopbackMcp, statelessMcp, structuredResult, type CapabilityProvider, type LoopbackMcp } from '@monkeyai/capability-kit'

// 渲染能力 monkeyai-render（docs/RUNTIME-ARCHITECTURE.md 第 4.1、6 节）：在隐藏窗口里渲染一页 HTML 并截图。
// 给设计能力做视觉检查用，不进引擎配置（agent: false），经 runtime 的 /cap 转发调用。

export const RENDER_MCP_NAME = 'monkeyai-render'
const TOOLS = [{
  name: 'render_html',
  description: 'Render one HTML page in an isolated hidden window and return an image data URL (JPEG for opaque output, PNG when transparency is present). Inline every asset first; the page cannot load workspace files, and remote resources that do not arrive within the render deadline are left out.',
  inputSchema: { type: 'object' as const, properties: { session_id: { type: 'string' }, path: { type: 'string' }, html: { type: 'string' }, width: { type: 'integer', minimum: 64, maximum: 16384 }, height: { type: 'integer', minimum: 64, maximum: 16384 } }, required: ['session_id', 'path', 'html', 'width', 'height'], additionalProperties: false },
}]
/** 能力调用方的临时文档归属；窗口 ID 都是正数 */
const RENDER_OWNER = -1
/** 同时渲染的上限：每次渲染都是一个隐藏窗口（整个渲染进程），评审循环重试时不能无限制堆起来 */
const MAX_CONCURRENT_RENDERS = 2
// A 20 MiB source image expands to roughly 26.7 MiB when inlined as base64.
// Keep enough room for the surrounding HTML and MCP JSON without allowing
// unbounded local allocations across concurrent hidden-window renders.
const MAX_RENDER_REQUEST_BYTES = 32 * 1024 * 1024

export interface RenderOptions {
  version: string
  /** 当前账号；渲染用它的预览分区 */
  accountId(): string | null
  render(ownerId: number, scope: { accountId: string; sessionId: string }, path: string, html: string, width: number, height: number): Promise<string>
}

export function renderCapability(options: RenderOptions): CapabilityProvider & { start(): Promise<void>; close(): Promise<void> } {
  const bearer = randomBytes(32).toString('base64url')
  let server: LoopbackMcp | null = null
  let active = 0
  const waiting: (() => void)[] = []
  const slot = async <T>(run: () => Promise<T>): Promise<T> => {
    if (active >= MAX_CONCURRENT_RENDERS) await new Promise<void>(resolve => waiting.push(resolve))
    active++
    try { return await run() }
    finally { active--; waiting.shift()?.() }
  }
  return {
    id: 'render',
    async start() {
      server ??= await startLoopbackMcp({
        name: RENDER_MCP_NAME,
        authenticate: token => token.length === bearer.length && timingSafeEqual(Buffer.from(token), Buffer.from(bearer)),
        maxBodyBytes: MAX_RENDER_REQUEST_BYTES,
        routes: { '/mcp/render': statelessMcp({ name: RENDER_MCP_NAME, version: options.version, tools: TOOLS, call: async (name, args) => {
          if (name !== 'render_html') throw new Error('unsupported_tool')
          const accountId = options.accountId()
          const { session_id: sessionId, path, html, width, height } = args as Record<string, unknown>
          if (!accountId || typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId) || typeof path !== 'string' || typeof html !== 'string') throw new Error('invalid_render_request')
          if (![width, height].every(value => Number.isInteger(value) && (value as number) >= 64 && (value as number) <= 16_384)) throw new Error('invalid_preview_bounds')
          return structuredResult({ data_url: await slot(() => options.render(RENDER_OWNER, { accountId, sessionId }, path, html, width as number, height as number)) })
        } }) },
      })
    },
    manifest(): CapabilityManifest | null {
      if (!server || !options.accountId()) return null
      return { schema_version: 1, kind: 'capability', id: 'render', version: options.version, provides: { mcp: [{ name: RENDER_MCP_NAME, url: server.url('/mcp/render'), headers: { Authorization: 'Bearer ' + bearer }, agent: false, tools: TOOLS.map(tool => tool.name) }] } }
    },
    async close() {
      await server?.close()
      server = null
    },
  }
}
