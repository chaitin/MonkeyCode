import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CapabilityHost, startLoopbackMcp, statelessMcp, structuredResult } from '@monkeyai/capability-kit'
import { DESIGN_UI_MCP_NAME, runtimeCapabilityUrl, type CapabilitiesSnapshot } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
// 测试直接起真的 runtime（假引擎）；生产代码不依赖 runtime
import { startRuntime, until } from '../../../packages/runtime/src/test-helpers/runtime-harness.ts'
import { startHttpServer } from '../../../packages/runtime/src/http/server.ts'
import { DesignCapability } from '../src/capability.ts'

// 设计能力的黑盒夹具：真 runtime（假引擎）+ 本机 HTTP 面 + 一个假的渲染能力；设计能力经 WebSocket 连 /acp 注册，
// 界面经 /cap 用 MCP 调它，引擎的工具调用直接打到它登记在会话配置里的地址。

export const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
export const EXPERT_DIR = fileURLToPath(new URL('../../../packages/design-expert/', import.meta.url))

export interface RenderInput { session_id: string; path: string; html: string; width: number; height: number }

export interface DesignOptions {
  /** 生图后端与模板下载；给了它，目录里就有图片模型 */
  fetch?: typeof globalThis.fetch
  imageModel?: boolean
  supportsVision?: boolean
  render?(input: RenderInput): string
  /** 沿用另一个夹具的 profile 目录（模拟重启） */
  root?: string
  /** 假引擎的环境变量 */
  env?: Record<string, string>
}

export async function startDesign(t: TestContext, options: DesignOptions = {}) {
  const h = await startRuntime(t, { imageModel: options.imageModel ?? Boolean(options.fetch), ...(options.supportsVision === undefined ? {} : { supportsVision: options.supportsVision }), ...(options.root ? { root: options.root } : {}), ...(options.env ? { env: options.env } : {}) })
  const http = await startHttpServer({ origins: [], acp: stream => h.runtime.app.connect(stream), capability: name => h.runtime.capabilityTarget(name) })
  t.after(() => http.close())
  const endpoint = { httpBase: `http://127.0.0.1:${http.port}`, token: http.token }

  // 渲染能力的替身：记下截图请求，回一张 1×1 的 PNG
  const renders: RenderInput[] = []
  const renderServer = await startLoopbackMcp({
    name: 'render',
    authenticate: token => token === 'render-bearer',
    routes: { '/mcp/render': statelessMcp({ name: 'monkeyai-render', version: 'test', tools: [{ name: 'render_html', inputSchema: { type: 'object' } }], call: async (_name, args) => {
      renders.push(args as unknown as RenderInput)
      return structuredResult({ data_url: options.render?.(args as unknown as RenderInput) ?? PNG_DATA_URL })
    } }) },
  })
  t.after(() => renderServer.close())
  await h.capability({ schema_version: 1, kind: 'capability', id: 'render', version: '1', provides: { mcp: [{ name: 'monkeyai-render', url: renderServer.url('/mcp/render'), headers: { Authorization: 'Bearer render-bearer' }, agent: false, tools: ['render_html'] }] } })

  const logs: string[] = []
  let design!: DesignCapability
  let host!: CapabilityHost
  /** 起一个设计能力"进程"（新凭据、空内存）连到同一个 runtime；重启场景再调一次 */
  const launch = async () => {
    const h2 = new CapabilityHost({ name: 'design-test', providers: [], onSessionDeleted: sessionId => design.sessions.forget(sessionId), log: line => { logs.push(line); if (process.env.DESIGN_DEBUG) console.log(line) } })
    const d = new DesignCapability({ version: 'test', expertDir: EXPERT_DIR, request: (method, params) => h2.request(method, params), endpoint: () => endpoint, log: line => logs.push(line), ...(options.fetch ? { fetch: options.fetch } : {}) })
    await d.start()
    h2.addProvider(d)
    h2.connect(endpoint)
    design = d
    host = h2
  }
  await launch()
  t.after(async () => { host.disconnect(); await design.close() })
  const watcher = h.client('design-watcher')
  await watcher.init()
  const revision = async () => (await watcher.agent.request<CapabilitiesSnapshot>(M.capabilitiesList.name, {})).revision
  await eventually(async () => (await watcher.agent.request<CapabilitiesSnapshot>(M.capabilitiesList.name, {})).capabilities.some(item => item.id === 'design'), 'design capability registration')
  /** 像 main 重启设计能力进程那样：旧的断开，新的注册上来（新凭据） */
  const restartDesign = async () => {
    const before = await revision()
    host.disconnect()
    await design.close()
    await eventually(async () => (await revision()) > before, 'design capability dropped')
    const dropped = await revision()
    await launch()
    await eventually(async () => (await revision()) > dropped, 'design capability re-registered')
    return design
  }

  // 界面：MCP 客户端经 runtime 的 /cap，收通知与进度
  const notifications: { method: string; params: Record<string, unknown> }[] = []
  const ui = new Client({ name: 'design-ui', version: '1' })
  ui.fallbackNotificationHandler = async notification => { notifications.push({ method: notification.method, params: (notification.params ?? {}) as Record<string, unknown> }) }
  await ui.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, DESIGN_UI_MCP_NAME)), { requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } } }))
  t.after(() => ui.close())

  /** 调界面工具；工具报错时以原因码抛出（与界面的 callCapability 一样） */
  const call = async <T = any>(tool: string, args: Record<string, unknown>, onprogress?: (progress: { progress: number; total?: number; message?: string }) => void): Promise<T> => {
    const result = await ui.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000, ...(onprogress ? { onprogress, resetTimeoutOnProgress: true } : {}) })
    if (result.isError) throw new Error((result.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text ?? 'capability_call_failed')
    return (result.structuredContent as { result: T }).result
  }

  type EngineConfig = { rules: { id: string; path: string }[]; builtin_tools?: { whitelist?: string[] }; mcp_config: { servers: { name: string; url?: string; headers?: Record<string, string>; tool_filter?: { whitelist?: string[] } }[] } }
  /** 会话建好时引擎收到的配置 */
  const created = (sessionId: string) => {
    const entry = [...h.engineLog()].reverse().find(item => item.direction === 'in' && item.message.method === 'session/create' && item.message.params?.session_id === sessionId)
    return entry?.message.params as { expert_id?: string; preload_tools?: string[]; permission_mode?: string; resource_config: EngineConfig } | undefined
  }
  /** 引擎此刻拿着的会话配置：建会话时的，或之后最近一次热更新推下来的 */
  const currentConfig = (sessionId: string): EngineConfig | undefined => {
    const entry = [...h.engineLog()].reverse().find(item => item.direction === 'in' && (item.message.method === 'session/create' || item.message.method === 'session/resources/update') && item.message.params?.session_id === sessionId)
    return (entry?.message.params as { resource_config?: EngineConfig } | undefined)?.resource_config
  }

  /**
   * 像引擎那样调设计能力的引擎工具：地址与请求头取自会话配置。
   * 引擎要求文本里的 JSON 与 structuredContent 一致，否则整次调用按协议错误失败（OhMyAgent internal/mcp/client.go），这里同样核对
   */
  const agentTool = async <T = any>(sessionId: string, server: 'monkeyai-canvas' | 'monkeyai-media', tool: string, args: Record<string, unknown>): Promise<{ isError?: boolean; result?: T; text?: string }> => {
    const entry = currentConfig(sessionId)?.mcp_config.servers.find(item => item.name === server)
    if (!entry?.url) throw new Error(`${server} is not configured for ${sessionId}`)
    const client = new Client({ name: 'engine', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers ?? {} } }))
    try {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 })
      const text = (result.content as { type: string; text?: string }[] | undefined)?.find(part => part.type === 'text')?.text
      if (result.structuredContent !== undefined && text !== undefined) {
        let parsed: unknown
        try { parsed = JSON.parse(text) } catch { parsed = undefined }
        if (parsed !== undefined) assert.deepStrictEqual(parsed, result.structuredContent, `${tool}: content JSON and structuredContent disagree`)
      }
      return { ...(result.isError ? { isError: true } : {}), result: result.structuredContent as T | undefined, ...(text ? { text } : {}) }
    } finally {
      await client.close()
    }
  }

  /** 界面重新连一个 MCP 客户端（设计能力重启后旧客户端的会话作废，界面的 callCapability 会这样换） */
  const freshUi = async () => {
    const client = new Client({ name: 'design-ui-2', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, DESIGN_UI_MCP_NAME)), { requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } } }))
    t.after(() => client.close())
    return async <T = any>(tool: string, args: Record<string, unknown>): Promise<T> => {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 })
      if (result.isError) throw new Error((result.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text ?? 'capability_call_failed')
      return (result.structuredContent as { result: T }).result
    }
  }

  return { ...h, endpoint, get design() { return design }, renders, notifications, logs, ui: call, freshUi, created, currentConfig, agentTool, restartDesign }
}

export async function eventually(check: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

export const selection = {
  designType: 'prototype',
  designTypeSource: 'user',
  templateRef: null,
  designSystemRef: null,
  mediaModelId: null,
} as const

export { acp, until }
