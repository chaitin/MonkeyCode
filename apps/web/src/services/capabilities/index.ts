import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, runtimeCapabilityUrl } from '@monkeyai/protocol'
import { onConnection } from '@/services/acp'
import { host } from '@/services/host'

// 界面调用能力：经 runtime 的 /cap/<server>/mcp 转发到能力进程的 MCP 服务（docs/RUNTIME-ARCHITECTURE.md 4.6）。
// 每个服务一个 MCP 客户端，跟着 ACP 连接走：运行时断开就关掉，重连后给还有订阅的服务重新打开，以免漏掉通知。

export type CapabilityNotification = (method: string, params: Record<string, unknown>) => void

const clients = new Map<string, { key: string; client: Promise<Client> }>()
const listeners = new Map<string, Set<CapabilityNotification>>()

function forget(server: string, client?: Promise<Client>): void {
  const entry = clients.get(server)
  if (!entry || (client && entry.client !== client)) return
  clients.delete(server)
  void entry.client.then(value => value.close()).catch(() => {})
}

async function open(server: string): Promise<Client> {
  const endpoint = await host.getRuntimeEndpoint()
  if (!endpoint) throw new Error(ErrorCode.runtimeUnavailable)
  const key = endpoint.httpBase + '\0' + endpoint.token
  const existing = clients.get(server)
  if (existing?.key === key) return existing.client
  if (existing) forget(server)
  const client = (async () => {
    const value = new Client({ name: 'monkeyai-web', version: '1' })
    value.fallbackNotificationHandler = async notification => {
      for (const listener of listeners.get(server) ?? []) listener(notification.method, (notification.params ?? {}) as Record<string, unknown>)
    }
    await value.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, server)), { requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } } }))
    return value
  })()
  clients.set(server, { key, client })
  client.catch(() => forget(server, client))
  return client
}

/** 调能力的一个工具，返回它的结构化结果。会话失效（能力或运行时重启过）时换新客户端再试一次 */
export async function callCapability<T>(server: string, tool: string, args: Record<string, unknown>): Promise<T> {
  const call = async () => {
    const client = await open(server)
    try {
      return await client.callTool({ name: tool, arguments: args })
    } catch (error) {
      forget(server)
      throw error
    }
  }
  const result = await call().catch(() => call())
  if (result.isError) {
    const text = (result.content as { type: string; text?: string }[] | undefined)?.find(part => part.type === 'text')?.text
    throw new Error(text || 'capability_call_failed')
  }
  return (result.structuredContent as { result: T } | undefined)?.result as T
}

/** 订阅一个服务的通知；有订阅时保持连接，运行时重连后自动接回 */
export function onCapabilityNotification(server: string, listener: CapabilityNotification): () => void {
  let set = listeners.get(server)
  if (!set) listeners.set(server, set = new Set())
  set.add(listener)
  void open(server).catch(() => {})
  return () => {
    set!.delete(listener)
    if (!set!.size) {
      listeners.delete(server)
      forget(server)
    }
  }
}

onConnection(connected => {
  if (!connected) {
    for (const server of [...clients.keys()]) forget(server)
    return
  }
  for (const server of listeners.keys()) void open(server).catch(() => {})
})
