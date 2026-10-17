/**
 * [INPUT]: 依赖真实能力客户端与 MCP 传输、宿主票据替身。
 * [OUTPUT]: 验证动态凭据、会话复用、通知恢复与变更请求不重放。
 * [POS]: Web MCP 客户端的连接和凭据生命周期回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as protocol from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

// 界面的能力客户端：经 /cap 转发，带本机 token；会话失效时换新客户端重试一次；跟着 ACP 连接断开与重连。

const originalFetch = globalThis.fetch
let sentHeaders = new Headers()
globalThis.fetch = async (_input, init) => { sentHeaders = new Headers(init?.headers); return new Response('{}', { headers: { 'Content-Type': 'application/json' } }) }
after(() => { globalThis.fetch = originalFetch })
type FakeTransportOptions = { fetch: (input: string | URL, init?: RequestInit) => Promise<Response> }

function fixture() {
  let endpoint: protocol.RuntimeEndpoint | null = { httpBase: 'http://127.0.0.1:52011', token: 'first' }
  const opened: { url: string; headers: Record<string, string>; closed: boolean; client: FakeClient }[] = []
  const connection = new Set<(connected: boolean) => void>()
  let failNext = 0
  let failWith = 'Session not found'
  const calls: string[] = []
  class FakeClient {
    fallbackNotificationHandler?: (notification: { method: string; params?: Record<string, unknown> }) => Promise<void>
    record!: (typeof opened)[number]
    transport!: { url: URL; options: FakeTransportOptions }
    async connect(transport: { url: URL; options: FakeTransportOptions }) {
      this.transport = transport
      await transport.options.fetch(transport.url, { method: 'POST' })
      this.record = { url: transport.url.href, headers: { Authorization: sentHeaders.get('Authorization')! }, closed: false, client: this }
      opened.push(this.record)
    }
    async close() { this.record.closed = true }
    async callTool(request: { name: string; arguments: Record<string, unknown> }, _schema?: unknown, options?: { timeout?: number }) {
      await this.transport.options.fetch(this.transport.url, { method: 'POST' })
      this.record.headers = { Authorization: sentHeaders.get('Authorization')! }
      calls.push(`${request.name}:${options?.timeout}`)
      if (failNext > 0) { failNext--; throw new Error(failWith) }
      if (request.name === 'broken') return { isError: true, content: [{ type: 'text', text: 'tool_failed' }] }
      return { structuredContent: { result: { tool: request.name, args: request.arguments } } }
    }
  }
  class FakeTransport {
    url: URL
    options: unknown
    constructor(url: URL, options: unknown) { this.url = url; this.options = options }
  }
  const loader = createSourceLoader({
    '@modelcontextprotocol/sdk/client/index.js': { Client: FakeClient },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': { StreamableHTTPClientTransport: FakeTransport },
    '@monkeyai/protocol': protocol,
    '@/services/acp': { onConnection: (listener: (connected: boolean) => void) => { connection.add(listener); return () => connection.delete(listener) } },
    '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint } },
  })
  const service = loader.load(loader.source('services/capabilities/index.ts')) as typeof import('../src/services/capabilities/index.ts')
  return { service, opened, calls, failNext: (n: number, message = 'Session not found') => { failNext = n; failWith = message }, setEndpoint: (value: typeof endpoint) => { endpoint = value }, connected: (value: boolean) => { for (const listener of connection) listener(value) } }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('tool calls go through the runtime proxy with the local token and return structured results', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.callCapability('monkeyai_browser_ui', 'browser_state', { session_id: 's1' }), { tool: 'browser_state', args: { session_id: 's1' } })
  assert.equal(f.opened.length, 1)
  assert.equal(f.opened[0].url, 'http://127.0.0.1:52011/cap/monkeyai_browser_ui/mcp')
  assert.deepEqual(f.opened[0].headers, { Authorization: 'Bearer first' })
  await f.service.callCapability('monkeyai_browser_ui', 'browser_state', { session_id: 's2' })
  assert.equal(f.opened.length, 1, 'one client per server')
  await assert.rejects(f.service.callCapability('monkeyai_browser_ui', 'broken', {}), /tool_failed/)
})

test('remote ticket renewal supplies the new token without replacing the MCP client', async () => {
  const f = fixture()
  const base = 'https://control.test/api/v1/endpoints/device/proxy/'
  f.setEndpoint({ httpBase: base, token: 'old-ticket', connectionId: 'same-connection' })
  await f.service.callCapability('browser', 'read', {})
  f.setEndpoint({ httpBase: base, token: 'new-ticket', connectionId: 'same-connection' })
  await f.service.callCapability('browser', 'read', {})
  assert.equal(f.opened.length, 1)
  assert.deepEqual(f.opened[0].headers, { Authorization: 'Bearer new-ticket' })
  f.connected(false)
})

test('a stale MCP session is replaced once, and a restarted runtime gets a client with its new token', async () => {
  const f = fixture()
  await f.service.callCapability('monkeyai_browser_ui', 'browser_state', {})
  f.failNext(1)
  await f.service.callCapability('monkeyai_browser_ui', 'browser_state', {})
  await tick()
  assert.equal(f.opened.length, 2)
  assert.equal(f.opened[0].closed, true)
  f.setEndpoint({ httpBase: 'http://127.0.0.1:52012', token: 'second' })
  await f.service.callCapability('monkeyai_browser_ui', 'browser_state', {})
  assert.equal(f.opened.at(-1)!.url, 'http://127.0.0.1:52012/cap/monkeyai_browser_ui/mcp')
  assert.deepEqual(f.opened.at(-1)!.headers, { Authorization: 'Bearer second' })
  f.setEndpoint(null)
  await assert.rejects(f.service.callCapability('other', 'x', {}), /runtime_unavailable/)
})

test('subscribers keep a connection for notifications and get it back after the runtime reconnects', async () => {
  const f = fixture()
  const received: unknown[] = []
  const stop = f.service.onCapabilityNotification('monkeyai_browser_ui', (method, params) => received.push([method, params]))
  await tick()
  assert.equal(f.opened.length, 1, 'subscribing opens the notification stream')
  await f.opened[0].client.fallbackNotificationHandler!({ method: 'notifications/monkeyai/browser/changed', params: { sessionId: 's1' } })
  assert.deepEqual(received, [['notifications/monkeyai/browser/changed', { sessionId: 's1' }]])
  f.connected(false)
  await tick()
  assert.equal(f.opened[0].closed, true)
  f.setEndpoint({ httpBase: 'http://127.0.0.1:52013', token: 'third' })
  f.connected(true)
  await tick()
  assert.equal(f.opened.length, 2)
  assert.equal(f.opened[1].url, 'http://127.0.0.1:52013/cap/monkeyai_browser_ui/mcp')
  stop()
  await tick()
  assert.equal(f.opened[1].closed, false, 'the last subscriber leaving keeps the client: calls may still be running on it')
  f.connected(false)
  await tick()
  assert.equal(f.opened[1].closed, true, 'it goes when the runtime connection does')
})

test('a timeout or tool failure leaves the shared client alone; a lost connection replaces it and resubscribes', async () => {
  const f = fixture()
  const received: unknown[] = []
  f.service.onCapabilityNotification('monkeyai-design', (method) => received.push(method))
  await tick()
  assert.equal(f.opened.length, 1)
  f.failNext(1, 'MCP error -32001: Request timed out')
  await assert.rejects(f.service.callCapability('monkeyai-design', 'design_catalog', {}), /timed out/)
  await tick()
  assert.equal(f.opened.length, 1, 'no new client')
  assert.equal(f.opened[0].closed, false, 'the client running other calls and the notification stream stays')
  await assert.rejects(f.service.callCapability('monkeyai-design', 'broken', {}), /tool_failed/)
  assert.equal(f.opened[0].closed, false)
  const lost = Object.assign(new Error('MCP error -32000: Connection closed'), { code: -32000 })
  f.failNext(1, lost.message)
  await assert.rejects(f.service.callCapability('monkeyai-design', 'canvas_media', {}), /Connection closed/)
  await tick()
  assert.equal(f.opened[0].closed, true, 'a dead connection is dropped')
  assert.equal(f.opened.length, 2, 'and reopened for the subscriber')
  await f.opened[1].client.fallbackNotificationHandler!({ method: 'notifications/monkeyai/design/canvas', params: {} })
  assert.deepEqual(received, ['notifications/monkeyai/design/canvas'])
})

test('subscribers are told to resync whenever a new client takes over, not for the client already connected', async () => {
  const f = fixture()
  await f.service.callCapability('monkeyai-design', 'canvas_get', {})
  let resyncs = 0
  f.service.onCapabilityNotification('monkeyai-design', () => {}, { resync: () => { throw new Error('one subscriber failing') } })
  const stop = f.service.onCapabilityNotification('monkeyai-design', () => {}, { resync: () => { resyncs++ } })
  await tick()
  assert.equal(f.opened.length, 1)
  assert.equal(resyncs, 0, 'the client connected before subscribing has not missed anything')
  // 运行时重启：断开时客户端关掉，重连后给订阅者换新客户端
  f.connected(false)
  await tick()
  f.connected(true)
  await tick()
  assert.equal(f.opened.length, 2)
  assert.equal(resyncs, 1, 'a failing subscriber does not keep the others from resyncing')
  // 连接断了（能力进程重启）：换新客户端接回通知流
  f.failNext(1, 'MCP error -32000: Connection closed')
  await assert.rejects(f.service.callCapability('monkeyai-design', 'canvas_get', {}), /Connection closed/)
  await tick()
  assert.equal(f.opened.length, 3)
  assert.equal(resyncs, 2)
  stop()
  f.connected(false)
  await tick()
  await f.service.callCapability('monkeyai-design', 'canvas_get', {})
  assert.equal(resyncs, 2, 'an unsubscribed listener is not told any more')
})

test('a call that fails after reaching the capability is not repeated, and long operations get their own deadline', async () => {
  const f = fixture()
  f.failNext(1, 'network error mid-request')
  await assert.rejects(f.service.callCapability('monkeyai-design', 'canvas_apply', { sessionId: 's1' }), /network error mid-request/)
  assert.equal(f.calls.filter(call => call.startsWith('canvas_apply')).length, 1, 'a mutation that may have run is not sent twice')
  await f.service.callCapability('monkeyai-design', 'canvas_media', {}, { timeout: 600_000 })
  assert.equal(f.calls.at(-1), 'canvas_media:600000')
})
