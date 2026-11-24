/**
 * [INPUT]: 依赖契约运行时、显式 WebSocket、设计能力与控制面、渲染和媒体替身。
 * [OUTPUT]: 提供已注册能力的夹具，按桌面专家或云端普通媒体选择就绪条件；可注入真实引擎及执行端 PPTX 导出替身。
 * [POS]: 设计能力跨进程测试的组合入口；显式等待专家发布，不依赖请求时序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CapabilityHost, startLoopbackMcp, statelessMcp, structuredResult } from '@monkeyai/capability-kit'
import { DESIGN_UI_MCP_NAME, runtimeCapabilityUrl, type CapabilitiesSnapshot, type CapabilityManifest } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
// 测试起真的运行时（Go 内核 + 假引擎）和一个控制面替身，零件借契约套件的；生产代码不依赖它们
import { ACCESS_TOKEN, GATEWAY_KEY, MODEL_ID, REFRESH_TOKEN, startControlPlane } from '../../../packages/contract/src/control-plane.ts'
import { launchRuntime } from '../../../packages/contract/src/launch.ts'
import type { Wire } from '../../../packages/contract/src/wire.ts'
import { BUILTIN_DESIGN_EXPERT_ID, DesignCapability } from '../src/capability.ts'
import { createFixtureResources } from './resource-fixtures.ts'

// 设计能力的黑盒夹具：真 runtime（Go 内核 + 假引擎）+ 回环地址上的控制面替身 + 一个假的渲染能力；设计能力经 WebSocket 连 /acp 注册，
// 界面经 /cap 用 MCP 调它，引擎的工具调用直接打到它登记在会话配置里的地址。

export const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWNgYGD4DwIADvoE/LLwHd0AAAAASUVORK5CYII='
export const EXPERT_DIR = fileURLToPath(new URL('../../../packages/design-expert/', import.meta.url))
/** 运行时从控制面领到的网关密钥：设计能力生图时带的 x-api-key */
export { GATEWAY_KEY }

const PROTOCOL_VERSION = 1

export interface RenderInput { session_id: string; path: string; html: string; width: number; height: number }

export interface DesignOptions {
  /** 只登记云端整图工具。 */
  imagesOnly?: boolean
  /** 生图后端与模板下载；给了它，目录里就有图片模型 */
  fetch?: typeof globalThis.fetch
  imageModel?: boolean
  supportsVision?: boolean
  render?(input: RenderInput): string
  exportPptx?(args: Record<string, unknown>): Promise<unknown>
  /** 沿用另一个夹具的根目录（profile 与工作区都在里面；模拟重启） */
  root?: string
  /** 显式验证真实引擎；普通用例仍使用协议替身。 */
  engineBin?: string
  /** 假引擎的环境变量 */
  env?: Record<string, string>
  /** 设计资源替身；缺省使用离线夹具 */
  resources?: import('../src/catalog/resource-client.ts').DesignResourceClient
}

export interface EngineLogEntry {
  direction: 'in' | 'out'
  message: { method?: string; id?: number; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } }
}

/** JSON-RPC 错误照 ACP 的 RequestError 形状抛：测试按 error.data.reason 判定 */
async function rpc<T>(wire: Wire, method: string, params?: unknown): Promise<T> {
  const outcome = await wire.call(method, params)
  if ('error' in outcome) throw Object.assign(new Error(`${method}: ${outcome.error.message}`), { code: outcome.error.code, data: outcome.error.data })
  return outcome.result as T
}

export async function startDesign(t: TestContext, options: DesignOptions = {}) {
  const cp = await startControlPlane({ imageModel: options.imageModel ?? Boolean(options.fetch), ...(options.supportsVision === undefined ? {} : { supportsVision: options.supportsVision }) })
  t.after(() => cp.close())
  const rt = await launchRuntime({
    serverUrl: cp.url,
    credentials: { server: cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString() } },
    ...(options.root ? { root: options.root } : {}),
    ...(options.engineBin ? { engineBin: options.engineBin } : {}),
    ...(options.env ? { env: options.env } : {}),
  })
  t.after(() => rt.dispose())
  const endpoint = rt.endpoint
  // 目录拉下来之前 session/new 会因为没有模型被拒绝：等第一次同步完成
  const setup = await rt.connect()
  await setup.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  await setup.request(M.configSync.name, {})
  await setup.close()
  const engineLog = () => rt.engineLog() as EngineLogEntry[]

  /** 以能力进程身份连上运行时并注册清单；运行时让它重置（引擎重启）时原样再注册 */
  const capability = async (manifest: CapabilityManifest) => {
    const wire = await rt.connect({ timeoutMs: 60_000 })
    t.after(() => wire.close())
    wire.handle(M.capabilitySession.name, () => ({}))
    wire.handle(M.capabilityReset.name, async () => {
      await wire.request(M.capabilitiesRegister.name, { manifest })
      return {}
    })
    await wire.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { _meta: { role: 'capability' } } })
    await wire.request(M.capabilitiesRegister.name, { manifest })
    return wire
  }

  /** 像界面那样连 /acp：先 init，再建会话、发消息 */
  const client = (name: string) => {
    const pending = rt.connect({ timeoutMs: 60_000 })
    t.after(async () => (await pending).close())
    const request = async <T = Record<string, unknown>>(method: string, params?: unknown): Promise<T> => rpc<T>(await pending, method, params)
    return {
      name,
      agent: { request, notify: async (method: string, params?: unknown) => (await pending).notify(method, params) },
      wire: () => pending,
      init: () => request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }),
      newSession: async (meta: Record<string, unknown> = {}): Promise<string> => (await request<{ sessionId: string }>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID, ...meta } })).sessionId,
      prompt: (sessionId: string, message: string) => request<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text: message }] }),
      cancel: async (sessionId: string) => (await pending).notify('session/cancel', { sessionId }),
      load: (sessionId: string) => request('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] }),
      close: async () => (await pending).close(),
    }
  }

  // 渲染能力的替身：记下截图请求，回一张 1×1 的 PNG
  const renders: RenderInput[] = []
  const renderServer = await startLoopbackMcp({
    name: 'render',
    authenticate: token => token === 'render-bearer',
    routes: { '/mcp/render': statelessMcp({ name: 'monkeyai-render', version: 'test', tools: [{ name: 'render_html', inputSchema: { type: 'object' } }, ...(options.exportPptx ? [{ name: 'export_pptx', inputSchema: { type: 'object' as const } }] : [])], call: async (name, args) => {
      if (name === 'export_pptx' && options.exportPptx) return structuredResult(await options.exportPptx(args))
      renders.push(args as unknown as RenderInput)
      return structuredResult({ data_url: options.render?.(args as unknown as RenderInput) ?? PNG_DATA_URL })
    } }) },
  })
  t.after(() => renderServer.close())
  await capability({ schema_version: 1, kind: 'capability', id: 'render', version: '1', provides: { mcp: [{ name: 'monkeyai-render', url: renderServer.url('/mcp/render'), headers: { Authorization: 'Bearer render-bearer' }, agent: false, tools: ['render_html', ...(options.exportPptx ? ['export_pptx'] : [])] }] } })

  const logs: string[] = []
  let design!: DesignCapability
  let host!: CapabilityHost
  /** 起一个设计能力"进程"（新凭据、空内存）连到同一个 runtime；重启场景再调一次 */
  const launch = async () => {
    const h2 = new CapabilityHost({ WebSocket, name: 'design-test', providers: [], onSessionDeleted: sessionId => design.sessions.forget(sessionId), onAuthChanged: () => design.credentialsChanged(), log: line => { logs.push(line); if (process.env.DESIGN_DEBUG) console.log(line) } })
    const d = new DesignCapability({ imagesOnly: options.imagesOnly, version: 'test', expertDir: EXPERT_DIR, request: (method, params) => h2.request(method, params), endpoint: () => endpoint, log: line => logs.push(line), ...(options.fetch ? { fetch: options.fetch } : {}), resources: options.resources ?? createFixtureResources() })
    await d.start()
    h2.addProvider(d)
    h2.connect(endpoint)
    design = d
    host = h2
  }
  await launch()
  t.after(async () => { host.disconnect(); await design.close() })
  const watcher = client('design-watcher')
  await watcher.init()
  const revision = async () => (await watcher.agent.request<CapabilitiesSnapshot>(M.capabilitiesList.name, {})).revision
  await eventually(async () => (await watcher.agent.request<CapabilitiesSnapshot>(M.capabilitiesList.name, {})).capabilities.some(item => item.id === 'design'), 'design capability registration')
  // 桌面专家随此夹具提供。云端普通媒体仅依赖注册；单文件内的整图专家由发行验收读取。
  if (!options.imagesOnly) await eventually(async () => {
    const view = await watcher.agent.request<{ expertSummaries: { id: string }[] }>(M.configGet.name, {})
    return view.expertSummaries.some(expert => expert.id === BUILTIN_DESIGN_EXPERT_ID)
  }, 'design expert publication')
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
    const entry = [...engineLog()].reverse().find(item => item.direction === 'in' && item.message.method === 'session/create' && item.message.params?.session_id === sessionId)
    return entry?.message.params as { expert_id?: string; preload_tools?: string[]; permission_mode?: string; resource_config: EngineConfig } | undefined
  }
  /** 引擎此刻拿着的会话配置：建会话时的，或之后最近一次热更新推下来的 */
  const currentConfig = (sessionId: string): EngineConfig | undefined => {
    const entry = [...engineLog()].reverse().find(item => item.direction === 'in' && (item.message.method === 'session/create' || item.message.method === 'session/resources/update') && item.message.params?.session_id === sessionId)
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

  /** 像宿主退出那样停掉运行时（profile 留着，可以用同一个 root 再起） */
  const close = async (): Promise<void> => { await rt.stop() }

  return {
    root: rt.root,
    profileDir: rt.profileDir,
    workspace: rt.workspace,
    endpoint,
    serverUrl: cp.url,
    runtime: rt,
    engineLog,
    client,
    capability,
    close,
    get design() { return design },
    renders,
    notifications,
    logs,
    ui: call,
    freshUi,
    created,
    currentConfig,
    agentTool,
    restartDesign,
  }
}

export async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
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
