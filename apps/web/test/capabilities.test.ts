/**
 * [INPUT]: 依赖真实能力客户端与 MCP 传输、宿主票据替身。
 * [OUTPUT]: 验证动态凭据、会话复用、通知恢复、旧连接隔离、原始 HTTP 错误保留与变更请求不重放。
 * [POS]: Web MCP 客户端的连接和凭据生命周期回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as protocol from '@monkeyai/protocol'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createSourceLoader } from './helpers/load-source.ts'

// 界面的能力客户端：经 /cap 转发，带本机 token；会话失效时换新客户端重试一次；跟着 ACP 连接断开与重连。

const originalFetch = globalThis.fetch
let sentHeaders = new Headers()
globalThis.fetch = async (_input, init) => { sentHeaders = new Headers(init?.headers); return new Response('{}', { headers: { 'Content-Type': 'application/json' } }) }
after(() => { globalThis.fetch = originalFetch })
type FakeTransportOptions = { fetch: (input: string | URL, init?: RequestInit) => Promise<Response> }

function fixture(imageFeatures?: () => Promise<protocol.ImageProcessingStatus>) {
  let endpoint: protocol.RuntimeEndpoint | null = { httpBase: 'http://127.0.0.1:52011', token: 'first' }
  const opened: { url: string; headers: Record<string, string>; closed: boolean; client: FakeClient }[] = []
  const connection = new Set<(connected: boolean) => void>()
  let failNext = 0
  let failWith = 'Session not found'
  const calls: string[] = []
  class FakeClient {
    onerror?: (error: Error) => void
    onclose?: () => void
    fallbackNotificationHandler?: (notification: { method: string; params?: Record<string, unknown> }) => Promise<void>
    record!: (typeof opened)[number]
    transport!: { url: URL; options: FakeTransportOptions }
    async connect(transport: { url: URL; options: FakeTransportOptions }) {
      this.transport = transport
      await transport.options.fetch(transport.url, { method: 'POST' })
      this.record = { url: transport.url.href, headers: { Authorization: sentHeaders.get('Authorization')! }, closed: false, client: this }
      opened.push(this.record)
    }
    async close() { this.record.closed = true; this.onclose?.() }
    async callTool(request: { name: string; arguments: Record<string, unknown> }, _schema?: unknown, options?: { timeout?: number }) {
      await this.transport.options.fetch(this.transport.url, { method: 'POST' })
      this.record.headers = { Authorization: sentHeaders.get('Authorization')! }
      calls.push(`${request.name}:${options?.timeout}`)
      if (failNext > 0) { failNext--; const error = new Error(failWith); this.onerror?.(error); throw error }
      if (request.name === 'design_features' && imageFeatures) return { structuredContent: { result: { features: { imageProcessing: await imageFeatures() } } } }
      if (request.name === 'image-unavailable') return { isError: true, structuredContent: { result: protocol.imageUnavailable('design_image', 'unsupported_cpu').failure } }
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
    '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint }, windowTarget: () => undefined },
  })
  const service = loader.load(loader.source('services/capabilities/index.ts')) as typeof import('../src/services/capabilities/index.ts')
  return { service, loader, opened, calls, failNext: (n: number, message = 'Session not found') => { failNext = n; failWith = message }, setEndpoint: (value: typeof endpoint) => { endpoint = value }, connected: (value: boolean) => { for (const listener of connection) listener(value) } }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('retired connection notifications cannot overwrite image features during or after reconnect', async t => {
  const old: protocol.ImageProcessingStatus = { executor: 'design_image', instanceId: 'old', revision: 9, state: 'unavailable', reason: 'unsupported_cpu' }
  const current: protocol.ImageProcessingStatus = { executor: 'design_image', instanceId: 'current', revision: 1, state: 'available' }
  let status: protocol.ImageProcessingStatus = old
  let hold = false
  let complete: ((value: protocol.ImageProcessingStatus) => void) | undefined
  const f = fixture(() => hold ? new Promise(resolve => { complete = resolve }) : Promise.resolve(status))
  const { watchImageFeatures } = f.loader.load(f.loader.source('services/design/image-features.ts')) as typeof import('../src/services/design/image-features.ts')
  const views: import('../src/services/design/image-features.ts').ImageFeaturesView[] = []
  const stop = watchImageFeatures(value => views.push(value))
  t.after(() => { stop(); f.connected(false) })
  await tick()
  assert.deepEqual(views.at(-1)?.status, old)
  const retired = f.opened[0].client
  hold = true
  f.connected(false)
  await tick()
  f.connected(true)
  await tick()
  assert.equal(f.opened.length, 2)
  assert.deepEqual(views.at(-1), { checking: true })
  const notification = { method: protocol.DESIGN_FEATURES_CHANGED, params: { features: { imageProcessing: old } } }
  await retired.fallbackNotificationHandler!(notification)
  assert.deepEqual(views.at(-1), { checking: true }, '旧连接的迟到通知不能占据新查询的实例')
  assert.ok(complete)
  complete(current)
  await tick()
  assert.deepEqual(views.at(-1)?.status, current)
  await retired.fallbackNotificationHandler!(notification)
  assert.deepEqual(views.at(-1)?.status, current, '查询完成后仍拒绝旧连接的通知')
  status = current
  hold = false
  f.connected(false)
  await tick()
  f.connected(true)
  await tick()
  assert.equal(f.opened.length, 3)
  assert.deepEqual(views.at(-1)?.status, current, '同一设计实例重连后仍可恢复')
})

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

test('real SDK preserves HTTP 413 without closing concurrent calls or the shared client', async t => {
  const previous = globalThis.fetch
  const endpoint: protocol.RuntimeEndpoint = { httpBase: 'http://127.0.0.1:52011', token: 'test' }
  const requests: string[] = []
  let release!: () => void
  let started!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  globalThis.fetch = async (_input, init) => {
    if (init?.method === 'GET') return new Response(null, { status: 405 })
    const message = JSON.parse(String(init?.body))
    requests.push(message.method === 'tools/call' ? message.params.name : message.method)
    const json = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json', 'mcp-session-id': 'session' } })
    if (message.method === 'initialize') return json({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } })
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (message.params.name === 'too-large') return new Response('Payload too large', { status: 413 })
    if (message.params.name === 'long-call') { started(); await pending }
    return json({ content: [], structuredContent: { result: { ok: true } } })
  }
  t.after(() => { release(); globalThis.fetch = previous })
  const loader = createSourceLoader({
    '@modelcontextprotocol/sdk/client/index.js': { Client },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': { StreamableHTTPClientTransport },
    '@/services/acp': { onConnection: () => () => {} },
    '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint } },
  })
  const service = loader.load(loader.source('services/capabilities/index.ts')) as typeof import('../src/services/capabilities/index.ts')
  const longCall = service.callCapability('design', 'long-call', {})
  await waiting
  await assert.rejects(service.callCapability('design', 'too-large', {}), (error: any) => {
    assert.equal(error.code, 413)
    assert.match(error.message, /请求内容过大.*HTTP 413/)
    assert.doesNotMatch(error.message, /Connection closed/)
    assert.equal(error.cause.code, 413)
    return true
  })
  release()
  assert.deepEqual(await longCall, { ok: true })
  assert.deepEqual(await service.callCapability('design', 'next-call', {}), { ok: true })
  assert.equal(requests.filter(name => name === 'initialize').length, 1)
  assert.equal(requests.filter(name => name === 'too-large').length, 1, '超限请求不能自动重放')
})

test('a closed notification client is replaced and transient SDK errors leave it connected', async () => {
  const f = fixture()
  const stop = f.service.onCapabilityNotification('design', () => {})
  await tick()
  const client = f.opened[0].client
  client.onerror?.(new Error('SSE stream disconnected: network error'))
  await tick()
  assert.equal(f.opened.length, 1, '瞬断交给 SDK 恢复，不打断其它请求')
  client.onclose?.()
  // 连接恢复有退避；一次正常调用也能立即打开新客户端。
  await f.service.callCapability('design', 'canvas_get', {})
  assert.equal(f.opened.length, 2)
  stop(); f.connected(false)
})

test('an expired notification session or exhausted reconnect replaces the client', async () => {
  for (const error of [Object.assign(new Error('Streamable HTTP error: Failed to open SSE stream: Not Found'), { code: 404 }), new Error('Maximum reconnection attempts (2) exceeded.')]) {
    const f = fixture(), stop = f.service.onCapabilityNotification('design', () => {})
    await tick()
    f.opened[0].client.onerror?.(error)
    await tick()
    assert.equal(f.opened[0].closed, true)
    await f.service.callCapability('design', 'canvas_get', {})
    assert.equal(f.opened.length, 2)
    stop(); f.connected(false)
  }
})

test('a call that fails after reaching the capability is not repeated, and long operations get their own deadline', async () => {
  const f = fixture()
  f.failNext(1, 'network error mid-request')
  await assert.rejects(f.service.callCapability('monkeyai-design', 'canvas_apply', { sessionId: 's1' }), /network error mid-request/)
  assert.equal(f.calls.filter(call => call.startsWith('canvas_apply')).length, 1, 'a mutation that may have run is not sent twice')
  await f.service.callCapability('monkeyai-design', 'canvas_media', {}, { timeout: 600_000 })
  assert.equal(f.calls.at(-1), 'canvas_media:600000')
})

test('typed image unavailability preserves details without reconnecting or replaying the tool', async () => {
  const f = fixture()
  await assert.rejects(f.service.callCapability('monkeyai-design', 'image-unavailable', {}), error => protocol.imageCapabilityFailure(error)?.reason === 'unsupported_cpu')
  assert.equal(f.calls.length, 1)
  assert.equal(f.opened.length, 1)
  assert.equal(f.opened[0].closed, false)
})
