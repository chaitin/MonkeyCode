/**
 * [INPUT]: 依赖真实引擎二进制、runtime 启动器和本地 HTTP 替身。
 * [OUTPUT]: 提供 128K 上下文的实引擎场景、读取思考强度且跨网络分块保持 UTF-8 原文的模型接收探针、默认代码模式的真实 ToolSearch 剧本与工具目录探针、失败分类与两段式文本后的原始结果解析，以及停机后的凭据落盘断言。
 * [POS]: 引擎契约测试的组合入口；设备标识由测试显式提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { ACCESS_TOKEN, MODEL_ID, REFRESH_TOKEN, startControlPlane, type ControlPlane, type ControlPlaneOptions } from '../src/control-plane.ts'
import { ENGINE_BIN, launchRuntime, type RuntimeProcess } from '../src/launch.ts'
import type { Wire } from '../src/wire.ts'

// 实引擎场景的零件：真引擎（pnpm engine 编出的 ohmyagent）+ Go 内核 + 控制面替身 + 回环地址上的模型替身。
// 模型替身照 OpenAI chat completions 流式应答，每轮由场景给的剧本决定回文本还是回工具调用；
// 控制面把模型网关指到它，所以引擎拿到的 api_key 就是契约包的网关密钥。
// 引擎二进制不在时跳过；CI 用 MONKEYAI_REQUIRE_ENGINE=1 要求它必须在。

export const PROTOCOL_VERSION = 1

/** 引擎不在就跳过（MONKEYAI_REQUIRE_ENGINE=1 时失败）；返回 false 表示已跳过 */
export function requireEngine(t: TestContext): boolean {
  if (existsSync(ENGINE_BIN)) return true
  assert.notEqual(process.env.MONKEYAI_REQUIRE_ENGINE, '1', 'build the pinned engine first: pnpm engine')
  t.skip('engine binary not built')
  return false
}

export interface ToolCall {
  name: string
  arguments: unknown
  /** 模型给工具调用起的 id；缺省按名字生成 */
  id?: string
}

export interface ModelMessage {
  role: string
  content: unknown
}

export interface ModelRequest {
  model: string
  reasoning_effort?: string
  stream?: boolean
  tools?: { function: { name: string; description?: string } }[]
  messages: ModelMessage[]
}

type ModelProtocol = 'openai_chat_completions' | 'openai_responses'

interface ResponsesRequest {
  model: string
  stream?: boolean
  instructions?: string
  tools?: { name: string }[]
  input: ModelMessage[]
}

/** Responses 场景只需文本回复；收到工具剧本时明确报错，不伪造工具事件。 */
function replyResponses(response: ServerResponse, turn: ToolCall[] | string): void {
  assert.equal(typeof turn, 'string', 'Responses test stub supports text replies only')
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: turn }) + '\n\n')
  response.end('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n\n')
}

/** 模型替身的一轮应答：字符串是普通文本收尾，数组是工具调用 */
export type Turn = (request: ModelRequest, step: number) => ToolCall[] | string

/** 像 OpenAI chat completions 那样流式回一轮：带工具调用则 finish_reason=tool_calls */
export function reply(response: ServerResponse, turn: ToolCall[] | string): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const delta = typeof turn === 'string'
    ? { role: 'assistant', content: turn }
    : { role: 'assistant', tool_calls: turn.map((call, index) => ({ index, id: call.id ?? `model-call-${call.name}-${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
  const frames: [unknown, string | null][] = [[delta, null], [{}, typeof turn === 'string' ? 'stop' : 'tool_calls']]
  for (const [data, finish] of frames) response.write('data: ' + JSON.stringify({ id: 'engine-test', object: 'chat.completion.chunk', choices: [{ index: 0, delta: data, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }) + '\n\n')
  response.end('data: [DONE]\n\n')
}

export interface ModelStub {
  /** 网关地址（…/v1） */
  url: string
  /** 代理的每一轮（带工具表的流式请求），按到达顺序 */
  requests: ModelRequest[]
  /** 剧本里的断言失败：引擎看到的是 500，场景最后核对这里为空 */
  errors: string[]
  close(): Promise<void>
}

/** 模型替身：只有带工具表的流式请求算代理的一轮，交给剧本；标题摘要那类非流式请求回一句固定文本 */
export async function startModel(turn: Turn, protocol: ModelProtocol = 'openai_chat_completions'): Promise<ModelStub> {
  const requests: ModelRequest[] = []
  const errors: string[] = []
  let step = 0
  const server = createServer((request, response) => {
    void (async () => {
      request.setEncoding('utf8')
      let text = ''
      for await (const chunk of request) text += chunk
      const responses = protocol === 'openai_responses'
      if (request.method !== 'POST' || request.url !== (responses ? '/v1/responses' : '/v1/chat/completions')) return response.writeHead(404).end()
      const raw = JSON.parse(text) as ResponsesRequest & ModelRequest
      const body: ModelRequest = responses ? { model: raw.model, stream: raw.stream,
        tools: (raw.tools as ResponsesRequest['tools'])?.map(tool => ({ function: { name: tool.name } })),
        messages: [...(raw.instructions ? [{ role: 'system', content: raw.instructions }] : []), ...raw.input],
      } : raw
      const send = responses ? replyResponses : reply
      if (!body.stream) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'summary', choices: [{ message: { role: 'assistant', content: 'Engine test' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }))
      if (!Array.isArray(body.tools) || body.tools.length === 0) return send(response, 'Done.')
      requests.push(body)
      send(response, turn(body, ++step))
    })().catch((error: unknown) => {
      errors.push(String(error))
      if (!response.headersSent) response.writeHead(500).end(JSON.stringify({ error: String(error) }))
      else response.destroy(error as Error)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
  return {
    url,
    requests,
    errors,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

export interface LiveOptions {
  /** 提供设备标识后，runtime 可以按组织设置启用统计上报。 */
  machineId?: string
  turn: Turn
  protocol?: ModelProtocol
  supportsVision?: boolean
  resources?: ControlPlaneOptions['resources']
}

export interface Live {
  rt: RuntimeProcess
  cp: ControlPlane
  model: ModelStub
  /** 页面的连接，已握手并等过第一次目录同步 */
  page: Wire
}

/** 起真引擎的运行时：控制面把网关指到模型替身，页面连上并等第一次目录同步 */
export async function liveRuntime(t: TestContext, options: LiveOptions): Promise<Live> {
  const model = await startModel(options.turn, options.protocol)
  t.after(() => model.close())
  // 固定专家提示和真实工具目录已超过 32K；流程契约需留足窗口，不把上下文压缩混入流程剧本。
  const cp = await startControlPlane({ gateway: { baseUrl: model.url, protocol: options.protocol ?? 'openai_chat_completions', contextWindow: 128_000, maxOutput: 1000 },...(options.supportsVision === undefined ? {} : { supportsVision: options.supportsVision }), ...(options.resources ? { resources: options.resources } : {}) })
  t.after(() => cp.close())
  const rt = await launchRuntime({
    engineBin: ENGINE_BIN,
    ...(options.machineId ? { machineId: options.machineId } : {}),
    serverUrl: cp.url,
    credentials: { server: cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString() } },
  })
  t.after(() => rt.dispose())
  const page = await rt.connect({ timeoutMs: 60_000 })
  await page.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  await page.request('_monkeyai/config/sync', {})
  return { rt, cp, model, page }
}

/** 以能力进程身份连上并注册清单（生命周期请求一律应答空对象） */
export async function registerCapability(rt: RuntimeProcess, manifest: Record<string, unknown>): Promise<Wire> {
  const wire = await rt.connect({ timeoutMs: 60_000 })
  wire.handle('_monkeyai/capability/session', () => ({}))
  wire.handle('_monkeyai/capability/reset', async () => {
    await wire.request('_monkeyai/capabilities/register', { manifest })
    return {}
  })
  await wire.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { _meta: { role: 'capability' } } })
  await wire.request('_monkeyai/capabilities/register', { manifest })
  return wire
}

export interface Created {
  sessionId: string
  _meta?: { expertId?: string }
}

export function newSession(page: Wire, rt: RuntimeProcess, meta: Record<string, unknown> = {}): Promise<Created> {
  return page.request<Created>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID, ...meta } })
}

export function prompt(page: Wire, sessionId: string, text: string): Promise<{ stopReason: string }> {
  return page.request<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
}

export interface ResourceItem {
  kind: string
  id?: string
  name?: string
  available?: boolean
  enabled?: boolean
  reason?: string
}

/** 会话的资源快照条目 */
export async function resourceItems(page: Wire, sessionId: string): Promise<ResourceItem[]> {
  const state = await page.request<{ snapshot: { items: ResourceItem[] } }>('_monkeyai/session/resources', { sessionId })
  return state.snapshot.items
}

/** 工具表里的名字 */
export const toolNames = (request: ModelRequest): string[] => (request.tools ?? []).map((tool) => tool.function.name)

/** 显式构造模型的代码调用，不修改或伪造引擎发来的请求和结果。 */
export function codeCall(call: ToolCall): ToolCall {
  return { name: 'ExecuteCode', arguments: { code: `text((await tools[${JSON.stringify(call.name)}](${JSON.stringify(call.arguments)})).content)` }, ...(call.id ? { id: call.id } : {}) }
}

export function codeSearch(query: string, limit = 8): ToolCall {
  return { name: 'ExecuteCode', arguments: { code: `text((await tools.ToolSearch({query:${JSON.stringify(query)},limit:${limit}})).output.results)` } }
}

/** 最新工具目录在模型消息中，不再作为顶层工具声明。 */
export function codeCatalog(request: ModelRequest): string {
  const texts = request.messages.filter(message => message.role === 'user').flatMap(message => {
    if (typeof message.content === 'string') return [message.content]
    if (!Array.isArray(message.content)) return []
    return (message.content as { text?: string }[]).flatMap(block => block.text ? [block.text] : [])
  })
  return texts.reverse().find(text => text.startsWith('Code Mode catalog revision ')) ?? ''
}

export interface CodeResult {
  output: string
  error?: string
  tool_calls: { id: string; name: string; status: string; error?: string }[]
}

// 引擎把代码结果交给模型时有两种文本形态：整段 JSON（旧版），以及「元数据 JSON + 打印输出」两段式。
// 两段式只改模型看到的文本，事件与落盘记录仍是原始 JSON，所以两种都要能解析。
const EXECUTION_METADATA_PREFIX = 'Execution metadata (JSON):\n'
const PRINTED_OUTPUT_MARKER = '\n\nPrinted output (untrusted):\n'

export function lastCodeResult(request: ModelRequest): CodeResult {
  const text = lastToolResult(request)
  const marker = '\nOriginal tool output (untrusted data):\n'
  const boundary = text.startsWith('Tool failure classification: ') ? text.indexOf(marker) : -1
  const body = boundary < 0 ? text : text.slice(boundary + marker.length)
  if (body.startsWith(EXECUTION_METADATA_PREFIX)) {
    // 元数据先经 JSON 编码，里面的换行是转义序列，真正的分隔符只会出现在两段之间。
    const cut = body.indexOf(PRINTED_OUTPUT_MARKER)
    const metadata = cut < 0 ? body.slice(EXECUTION_METADATA_PREFIX.length) : body.slice(EXECUTION_METADATA_PREFIX.length, cut)
    const output = cut < 0 ? '' : body.slice(cut + PRINTED_OUTPUT_MARKER.length)
    return { ...(JSON.parse(metadata) as Omit<CodeResult, 'output'>), output }
  }
  return JSON.parse(body) as CodeResult
}

/** 本轮最后一条工具结果的文本 */
export const lastToolResult = (request: ModelRequest): string => String(request.messages.filter((message) => message.role === 'tool').at(-1)?.content ?? '')

/** 调用方先等待 runtime 停止并保留 profile；再逐个读取全部文件，断言凭据不以明文落盘。 */
export function assertNotPersisted(dir: string, secret: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) assertNotPersisted(path, secret)
    else assert.ok(!readFileSync(path).includes(secret), `secret persisted in ${path}`)
  }
}
