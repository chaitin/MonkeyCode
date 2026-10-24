/**
 * [INPUT]: 依赖控制面、引擎替身、runtime 启动器与独立协议客户端。
 * [OUTPUT]: 提供场景装配、会话操作和协议往来的金样归一函数。
 * [POS]: 黑盒契约测试的组合层；经真实进程和公开协议验证业务行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join, relative } from 'node:path'
import type { TestContext } from 'node:test'
import { ACCESS_TOKEN, REFRESH_TOKEN, MODEL_ID, startControlPlane, type ControlPlane, type ServerResources } from './control-plane.ts'
import { launchRuntime, type LaunchOptions, type RuntimeProcess } from './launch.ts'
import type { Normalizer } from './normalize.ts'
import type { Frame, RpcError, Wire, WireOptions } from './wire.ts'

// 场景共用的零件：起控制面与 runtime、连客户端、把往来记录整理成金样。

export const PROTOCOL_VERSION = 1

/** 和时序有关、条数不稳定的通知：金样里不收 */
export const NOISE = new Set(['_monkeyai/config/changed', '_monkeyai/session/resources/changed', '_monkeyai/resources/skills/packages/changed', '_monkeyai/capabilities/changed', '_monkeyai/device/remote/changed', '_monkeyai/auth/changed'])

export interface Scenario {
  rt: RuntimeProcess
  cp: ControlPlane | null
  n: Normalizer
}

/** 起一个 runtime；account 为真时带控制面与刚登录的 token（会话要用模型，必须有账号）；resources 是控制面上的资源目录 */
export async function scenario(t: TestContext, options: LaunchOptions & { account?: boolean; tokenLifetimeMs?: number; resources?: Partial<ServerResources> } = {}): Promise<Scenario> {
  const cp = options.account === false ? null : await startControlPlane({ resources: options.resources })
  if (cp) t.after(() => cp.close())
  const rt = await launchRuntime({
    ...options,
    ...(cp ? { serverUrl: cp.url, credentials: options.credentials ?? { server: cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + (options.tokenLifetimeMs ?? 3600_000)).toISOString() } } } : {}),
  })
  t.after(() => rt.dispose())
  // 目录拉下来之前 session/new 会因为没有模型被拒绝：用一个单独的连接等第一次同步完成，不进任何场景的记录
  if (cp) {
    const setup = await rt.connect()
    await setup.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    await setup.request('_monkeyai/config/sync', {})
    await setup.close()
  }
  return { rt, cp, n: rt.normalizer() }
}

/** 连上并握手；capability 为真时以能力进程身份 */
export async function client(rt: RuntimeProcess, options: WireOptions & { capability?: boolean } = {}): Promise<Wire> {
  const wire = await rt.connect(options)
  await wire.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: options.capability ? { _meta: { role: 'capability' } } : {} })
  return wire
}

export async function newSession(wire: Wire, rt: RuntimeProcess, meta: Record<string, unknown> = {}): Promise<string> {
  const result = await wire.request<{ sessionId: string }>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID, ...meta } })
  return result.sessionId
}

/** 等到这一轮的用户消息回显（from 之后的帧里），之后再发的请求与这一轮的先后才确定 */
export function turnStarted(wire: Wire, sessionId: string, from = 0): Promise<void> {
  const echoed = () => wire.frames.slice(from).some((frame) => {
    const params = frame.message.params as { sessionId?: string; update?: { sessionUpdate?: string } } | undefined
    return frame.direction === 'in' && frame.message.method === 'session/update' && params?.sessionId === sessionId && params.update?.sessionUpdate === 'user_message_chunk'
  })
  return wire.until(echoed, 'user message echo')
}

export function prompt(wire: Wire, sessionId: string, text: string) {
  return wire.request<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
}

/**
 * 错误只约定 code 和 data.reason（_monkeyai 方法与 runtime 自己的错误都带 reason）；
 * message 与参数校验库给的细节不入契约
 */
export function errorShape(error: RpcError): Record<string, unknown> {
  const data = error.data as Record<string, unknown> | undefined
  return { code: error.code, ...(data && typeof data === 'object' && typeof data.reason === 'string' ? { data } : {}) }
}

/**
 * 把一个连接上的往来整理成金样：按到达顺序，略去 NOISE；runtime 发来的请求按出现顺序编号（实现可以用自己的 id）。
 * 紧挨着的两条完全相同的通知算一条：快照类通知重发是幂等的，不入契约。
 * 只带队列快照的 session/state 里，eventSeq 取决于那一刻引擎事件落了几条，换成 <seq>。
 * 发出与收到的先后只在场景等过对方时才确定，场景要在发下一条之前等到该收的帧（见 until）。
 * [from, to) 是 wire.frames 的区间，用来只取一个场景片段
 */
export function transcript(wire: Wire, n: Normalizer, from = 0, to = wire.frames.length, noise: ReadonlySet<string> = NOISE): unknown[] {
  const inbound = new Map<unknown, string>()
  const out: unknown[] = []
  const frames: Frame[] = wire.frames.slice(from, to)
  for (const { direction, message } of frames) {
    if (typeof message.method === 'string' && noise.has(message.method)) continue
    if (direction === 'out') {
      if ('raw' in message) out.push({ send: 'raw', text: message.raw })
      else if (typeof message.method === 'string') out.push({ send: message.method, ...(message.id !== undefined ? { id: message.id } : {}), params: message.params ?? null })
      else out.push({ answer: inbound.get(message.id) ?? message.id, ...('error' in message ? { error: errorShape(message.error as RpcError) } : { result: message.result }) })
    } else if (typeof message.method === 'string') {
      if (message.id !== undefined) {
        const label = `<request:${inbound.size + 1}>`
        inbound.set(message.id, label)
        out.push({ recv: message.method, id: label, params: message.params ?? null })
      } else {
        const params = message.params as Record<string, unknown> | undefined
        const queueOnly = message.method === '_monkeyai/session/state' && params?.queue !== undefined && JSON.stringify(params.state) === '{}'
        const entry = { recv: message.method, params: queueOnly ? { ...params, eventSeq: '<seq>' } : params ?? null }
        if (JSON.stringify(out.at(-1)) !== JSON.stringify(entry)) out.push(entry)
      }
    } else if ('error' in message) out.push({ reply: message.id ?? null, error: errorShape(message.error as RpcError) })
    else out.push({ reply: message.id, result: message.result })
  }
  return n.value(out) as unknown[]
}

/**
 * 并发场景（队列、多个来源同时推送）用的整理方式：先后只在同一条流里比。
 * exchanges 是本端发起的请求与各自的应答、对端发来的请求与本端的回答；streams 按"方法 + 会话"分流，
 * 只带队列快照的 session/state 单独一条流。引擎事件与 runtime 自己的状态事件交错落盘，eventSeq 换成 <seq>
 */
export function channels(wire: Wire, n: Normalizer, from = 0, noise: ReadonlySet<string> = NOISE): { exchanges: unknown[]; streams: Record<string, unknown[]> } {
  const exchanges: Record<string, unknown>[] = []
  const pending = new Map<unknown, Record<string, unknown>>()
  const inbound = new Map<unknown, Record<string, unknown>>()
  const streams: Record<string, unknown[]> = {}
  for (const { direction, message } of wire.frames.slice(from)) {
    if (typeof message.method === 'string' && noise.has(message.method)) continue
    if (direction === 'out' && typeof message.method === 'string') {
      const entry: Record<string, unknown> = { send: message.method, params: message.params ?? null }
      exchanges.push(entry)
      if (message.id !== undefined) pending.set(message.id, entry)
    } else if (direction === 'out') {
      const entry = inbound.get(message.id)
      if (entry) entry.answer = 'error' in message ? { error: errorShape(message.error as RpcError) } : message.result
    } else if (typeof message.method === 'string' && message.id !== undefined) {
      const entry: Record<string, unknown> = { recv: message.method, params: message.params ?? null }
      exchanges.push(entry)
      inbound.set(message.id, entry)
    } else if (typeof message.method === 'string') {
      const params = (message.params ?? {}) as Record<string, unknown>
      const queueOnly = message.method === '_monkeyai/session/state' && params.queue !== undefined && JSON.stringify(params.state) === '{}'
      const meta = params._meta as Record<string, unknown> | undefined
      const value = message.method === 'session/update' && meta?.eventSeq !== undefined ? { ...params, _meta: { ...meta, eventSeq: '<seq>' } } : queueOnly || params.eventSeq !== undefined ? { ...params, eventSeq: '<seq>' } : params
      const key = `${message.method}${typeof params.sessionId === 'string' ? ' ' + params.sessionId : ''}${queueOnly ? ' queue' : ''}`
      const stream = streams[key] ??= []
      if (JSON.stringify(stream.at(-1)) !== JSON.stringify(value)) stream.push(value)
    } else {
      const entry = pending.get(message.id)
      if (entry) entry.reply = 'error' in message ? { error: errorShape(message.error as RpcError) } : message.result
    }
  }
  const normalizedStreams: Record<string, unknown[]> = {}
  const normalizedExchanges = n.value(exchanges) as unknown[]
  for (const key of Object.keys(streams).sort()) normalizedStreams[n.text(key)] = n.value(streams[key]) as unknown[]
  // 消息 id 由轮次开始时的事件序号派生（u-turn-12），同样随交错变：按首次出现编号；应答里的 eventSeq 也一样
  const turns = new Map<string, number>()
  const text = JSON.stringify({ exchanges: normalizedExchanges, streams: normalizedStreams })
    .replace(/"eventSeq":\d+/g, '"eventSeq":"<seq>"')
    .replace(/\b([ua])-turn-(\d+)\b/g, (_, role: string, seq: string) => {
      if (!turns.has(seq)) turns.set(seq, turns.size + 1)
      return `${role}-turn-<${turns.get(seq)}>`
    })
  return JSON.parse(text) as { exchanges: unknown[]; streams: Record<string, unknown[]> }
}

export interface HttpResult {
  status: number
  headers: Record<string, string>
  body: string
}

/** 原始 HTTP 请求：Host、Origin、Authorization 都由调用方决定 */
export function http(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => (body += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers as Record<string, string>, body }))
    })
    request.on('error', reject)
    request.end(options.body)
  })
}

/** 会话目录里的全部文件（docs/LOCAL-STORAGE.md）：jsonl 按行解析、json 解析、其余原文；键是相对 runtime/sessions 的路径 */
export function sessionFiles(profileDir: string): Record<string, unknown> {
  const dir = join(profileDir, 'runtime', 'sessions')
  const out: Record<string, unknown> = {}
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const path = join(dir, name)
    if (!statSync(path).isFile()) continue
    const text = readFileSync(path, 'utf8')
    out[relative(dir, path)] = name.endsWith('.jsonl') ? text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown) : name.endsWith('.json') ? JSON.parse(text) as unknown : text
  }
  return out
}
