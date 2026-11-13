/**
 * [INPUT]: 依赖MCP 客户端、当前设备凭据和 ACP 连接事件。
 * [OUTPUT]: 提供能力调用与可恢复的通知订阅，单次请求错误不关闭共享客户端，超限保留 HTTP 413；图片能力错误保留稳定代码与上下文，不触发重连。
 * [POS]: 能力 HTTP 每次请求取得当前票据，续期不重建业务会话；只分发当前客户端的通知。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, runtimeCapabilityUrl, ImageCapabilityError, imageCapabilityResultFailure } from '@monkeyai/protocol'
import { onConnection } from '@/services/acp'
import { host } from '@/services/host'
import { runtimeFetch } from '@/services/host/runtime-fetch'

// 界面调用能力：经 runtime 的 /cap/<server>/mcp 转发到能力进程的 MCP 服务（docs/RUNTIME-ARCHITECTURE.md 4.6）。
// 每个服务一个 MCP 客户端，跟着 ACP 连接走：运行时断开就关掉，重连后给还有订阅的服务重新打开。
// 有订阅的服务连不上（能力还没注册、能力进程重启过）时按退避重试，直到订阅取消。
// 旧客户端断开到新客户端连上之间推来的通知收不到：每换上一个新客户端就告诉订阅者（resync），由它们重新读一遍状态。

export type CapabilityNotification = (method: string, params: Record<string, unknown>) => void

export interface NotificationOptions {
  /** 这个服务换上了新客户端（通知流重新接上）：之前断开期间的通知可能漏了，按需重新读状态 */
  resync?(): void
}

const clients = new Map<string, { key: string; client: Promise<Client>; resolved?: Client }>()
const listeners = new Map<string, Set<CapabilityNotification>>()
const resyncs = new Map<string, Set<() => void>>()
const RETRY_MIN_MS = 500
const RETRY_MAX_MS = 30_000
/** 等着重试的定时器与下一次的间隔 */
const retries = new Map<string, ReturnType<typeof setTimeout>>()

/** 有订阅就保持一个打开的客户端；打不开按退避再试 */
function keep(server: string): void {
  if (!listeners.get(server)?.size || retries.has(server)) return
  void open(server).then(() => { retryDelays.delete(server) }, () => retry(server))
}
const retryDelays = new Map<string, number>()
function retry(server: string): void {
  if (!listeners.get(server)?.size || retries.has(server)) return
  const delay = Math.min((retryDelays.get(server) ?? RETRY_MIN_MS / 2) * 2, RETRY_MAX_MS)
  retryDelays.set(server, delay)
  retries.set(server, setTimeout(() => { retries.delete(server); keep(server) }, delay))
}

/** 丢掉一个服务的客户端；给了 only 就只在当前客户端正是它时丢（期间可能已经换过新的） */
function forget(server: string, only?: Promise<Client> | Client): void {
  const entry = clients.get(server)
  if (!entry || (only && entry.client !== only && entry.resolved !== only)) return
  clients.delete(server)
  void entry.client.then(value => value.close()).catch(() => {})
}

async function open(server: string): Promise<Client> {
  watchConnection()
  const endpoint = await host.getRuntimeEndpoint()
  if (!endpoint) throw new Error(ErrorCode.runtimeUnavailable)
  const key = endpoint.httpBase + '\0' + (endpoint.connectionId ?? endpoint.token)
  const existing = clients.get(server)
  if (existing?.key === key) return existing.client
  if (existing) forget(server)
  const client = (async () => {
    const value = new Client({ name: 'monkeyai-web', version: '1' })
    value.fallbackNotificationHandler = async notification => {
      if (clients.get(server)?.client !== client) return
      for (const listener of listeners.get(server) ?? []) listener(notification.method, (notification.params ?? {}) as Record<string, unknown>)
    }
    // SDK 在拒绝单次请求前也会触发 onerror；此时关闭客户端会把原始错误盖成 Connection closed。
    // 通知流的瞬断交给 SDK 重连，仅会话失效或重连耗尽时换客户端。
    value.onerror = error => {
      const message = error.message
      if (!(staleSession(error) && /^(?:Streamable HTTP error: )?Failed to open SSE stream:/.test(message)) && !/^Maximum reconnection attempts/.test(message)) return
      if (clients.get(server)?.client !== client) return
      forget(server, client)
      retry(server)
    }
    value.onclose = () => {
      if (clients.get(server)?.client !== client) return
      clients.delete(server)
      retry(server)
    }
    await value.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, server)), {
      fetch: (input, init) => runtimeFetch(endpoint, input, init),
    }))
    return value
  })()
  const entry: { key: string; client: Promise<Client>; resolved?: Client } = { key, client }
  clients.set(server, entry)
  client.then(value => {
    if (clients.get(server) !== entry) return
    entry.resolved = value
    announce(server)
  }, () => forget(server, client))
  return client
}

/** 新客户端连上了：让还在订阅的界面补读断开期间漏掉的状态；一个订阅者出错不影响别的 */
function announce(server: string): void {
  for (const resync of [...(resyncs.get(server) ?? [])]) {
    try { resync() } catch { /* 订阅者自己处理补读失败 */ }
  }
}

export interface CallOptions {
  /** 等应答的上限，默认 60 秒；媒体处理这类长操作要给长一些 */
  timeout?: number
  /** 能力报来的进度；有进度时超时从最近一次进度重新算 */
  onprogress?: (progress: { progress: number; total?: number; message?: string }) => void
}

/** MCP 会话失效（runtime 或能力重启过）：这时请求没被处理，换个客户端重发是安全的 */
function staleSession(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 404 || /Session not found/i.test(error instanceof Error ? error.message : String(error))
}

/** 连接已经断了（SDK 以 ConnectionClosed 拒绝所有在途请求）：这个客户端没用了 */
function connectionLost(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === -32000 || /Connection closed/i.test(error instanceof Error ? error.message : String(error))
}

/**
 * 调能力的一个工具，返回它的结构化结果；工具报错时以它给的原因抛出。
 * 连不上或会话失效时换新客户端再试一次；工具本身执行过的不重试，免得改动做两遍。
 * 一个服务的客户端由所有调用和订阅共用：只有会话失效或连接断了才换掉它，超时和工具自己的错误不动它，
 * 否则一次超时会让同一客户端上正在跑的长操作（分层、消除背景）一起失败，还会悄悄断掉画布通知
 */
export async function callCapability<T>(server: string, tool: string, args: Record<string, unknown>, options: CallOptions = {}): Promise<T> {
  const call = async () => {
    let client: Client
    try { client = await open(server) }
    catch (error) { return { retry: true as const, error } }
    try {
      return { result: await client.callTool({ name: tool, arguments: args }, undefined, { timeout: options.timeout ?? 60_000, ...(options.onprogress ? { onprogress: options.onprogress, resetTimeoutOnProgress: true } : {}) }) }
    } catch (error) {
      const stale = staleSession(error)
      if (stale || connectionLost(error)) {
        forget(server, client)
        // 有订阅的服务马上接回通知流
        keep(server)
      }
      if ((error as { code?: unknown } | null)?.code === 413) return { retry: false, error: Object.assign(new Error('请求内容过大（HTTP 413），请减小文件或使用分块上传'), { code: 413, cause: error }) }
      return { retry: stale, error }
    }
  }
  let attempt = await call()
  if ('error' in attempt && attempt.retry) attempt = await call()
  if ('error' in attempt) throw attempt.error
  const { result } = attempt
  if (result.isError) {
    const failure = imageCapabilityResultFailure(result)
    if (failure) throw new ImageCapabilityError(failure)
    const text = (result.content as { type: string; text?: string }[] | undefined)?.find(part => part.type === 'text')?.text
    throw new Error(text || 'capability_call_failed')
  }
  return (result.structuredContent as { result: T } | undefined)?.result as T
}

/**
 * 订阅一个服务的通知；有订阅时保持连接，运行时重连后自动接回。
 * 之后每换上一个新客户端（运行时或能力进程重启、连接断过）调一次 options.resync；订阅时已经连着的那个客户端不算。
 * 最后一个订阅者走了只停掉重试，客户端留着：它上面可能还有没跑完的调用（离开画布页面时分层还在跑），
 * 它会在运行时断开或换地址时关掉
 */
export function onCapabilityNotification(server: string, listener: CapabilityNotification, options: NotificationOptions = {}): () => void {
  let set = listeners.get(server)
  if (!set) listeners.set(server, set = new Set())
  set.add(listener)
  const resync = options.resync ? () => options.resync!() : undefined
  if (resync) {
    let callbacks = resyncs.get(server)
    if (!callbacks) resyncs.set(server, callbacks = new Set())
    callbacks.add(resync)
  }
  keep(server)
  return () => {
    if (resync) {
      resyncs.get(server)?.delete(resync)
      if (!resyncs.get(server)?.size) resyncs.delete(server)
    }
    set!.delete(listener)
    if (!set!.size) {
      listeners.delete(server)
      clearTimeout(retries.get(server))
      retries.delete(server)
      retryDelays.delete(server)
    }
  }
}

/** 第一次用到能力时才跟上 ACP 连接：只引入这个模块不该有副作用 */
let watching = false
function watchConnection(): void {
  if (watching) return
  watching = true
  onConnection(connected => {
    if (!connected) {
      for (const server of [...clients.keys()]) forget(server)
      return
    }
    for (const server of listeners.keys()) {
      clearTimeout(retries.get(server))
      retries.delete(server)
      retryDelays.delete(server)
      keep(server)
    }
  })
}
