/**
 * [INPUT]: 依赖真实正文读取器、可信端点请求和可控 HTTP 流。
 * [OUTPUT]: 验证大历史、Unicode、换票、撤销读取及跨设备隔离。
 * [POS]: 数据通道客户端回归；本机 ACP 与远程能力协商分别验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(t: TestContext) {
  const identity = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/api/v1/endpoints/device/proxy/', token: 'old', connectionId: 'connection', target: { ...identity, name: 'Win', transport: 'relay' } }
  let current: RuntimeEndpoint | null = endpoint
  const loader = createSourceLoader({ '@/services/host': { host: { getRuntimeEndpoint: async () => current } } })
  const { ClientSessionReads } = loader.load(loader.source('services/acp/session-reads.ts')) as typeof import('../src/services/acp/session-reads')
  const { runtimeFetch } = loader.load(loader.source('services/host/runtime-fetch.ts')) as typeof import('../src/services/host/runtime-fetch')
  const service = new ClientSessionReads()
  const calls: unknown[] = []
  const agent = { request: async (method: string, params: unknown) => { calls.push([method, params]); return { local: true } } } as unknown as ClientContext
  service.attach(agent, endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  t.after(() => service.detach())
  return { service, agent, endpoint, identity, calls, runtimeFetch, setCurrent: (value: typeof current) => { current = value } }
}

test('large history keeps full Unicode text and file references, using the renewed ticket', async t => {
  const f = fixture(t)
  const text = '中文👋'.repeat(300_000)
  const result = { session: { id: 's' }, messages: [{ parts: [{ type: 'text', text }, { fileRef: { ...f.identity, sessionId: 's', path: 'result.txt' } }] }], olderCursor: 'older' }
  const data = new TextEncoder().encode(JSON.stringify({ target: f.identity, result }))
  assert.ok(data.byteLength > 2 * 1024 * 1024)
  f.setCurrent({ ...f.endpoint, token: 'renewed' })
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), f.endpoint.httpBase + 'read/session')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer renewed')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    assert.deepEqual(JSON.parse(String(init?.body)), { method: '_monkeyai/session/messages', params: { sessionId: 's' } })
    let offset = 0
    return new Response(new ReadableStream({ pull(controller) {
      if (offset === data.length) { controller.close(); return }
      const end = Math.min(data.length, offset + 16381)
      controller.enqueue(data.slice(offset, end)); offset = end
    } }))
  })
  assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), result)
  assert.deepEqual(f.calls, [])
})

test('local reads retain ACP; remote reads require negotiation and never fall back', async t => {
  const f = fixture(t)
  f.service.attach(f.agent, undefined, undefined)
  assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/tool_output', { sessionId: 's', toolCallId: 't' }), { local: true })
  f.service.attach(f.agent, f.endpoint, undefined)
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/tool_output', {}), /session_reads_unavailable/)
  await assert.rejects(f.service.request(f.agent, 'session/new', {}), /session_reads_unavailable/)
  assert.equal(f.calls.length, 1)
})

test('wrong target, wrong session and byte overflow are rejected before returning content', async t => {
  const f = fixture(t)
  let response: unknown = { target: { ...f.identity, machineId: randomUUID() }, result: { session: { id: 's' } } }
  t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /device_target_changed/)
  response = { target: f.identity, result: { session: { id: 'another' } } }
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /session_read_failed/)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 16 })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /session_read_too_large/)
})

test('disconnect aborts an active body and rejects its late result after reconnect', async t => {
  const f = fixture(t)
  let body!: ReadableStreamDefaultController<Uint8Array>
  let signal!: AbortSignal
  let started!: () => void
  const reading = new Promise<void>(resolve => { started = resolve })
  t.mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => {
    signal = init!.signal!
    return new Response(new ReadableStream({ start(controller) { body = controller }, pull() { started() } }))
  })
  const pending = f.service.request(f.agent, '_monkeyai/session/tool_output', { sessionId: 's', toolCallId: 't' })
  const rejected = assert.rejects(pending, /device_target_changed/)
  await reading
  f.service.detach()
  assert.equal(signal.aborted, true)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  body.enqueue(new TextEncoder().encode(JSON.stringify({ target: f.identity, result: { output: 'late', length: 4 } })))
  await rejected
})

test('HTTP errors retain RPC details and credentials never leave the trusted proxy path', async t => {
  const f = fixture(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ error: { code: -32002, message: 'not_found', data: { id: 'missing' } } }, { status: 400 }) })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/tool_output', { sessionId: 's', toolCallId: 't' }), { code: -32002, message: 'not_found', data: { id: 'missing' } })
  for (const url of ['https://other.test/read/session', 'https://relay.test/api/v1/private']) await assert.rejects(f.runtimeFetch(f.endpoint, url), /device_target_changed/)
  f.setCurrent({ ...f.endpoint, connectionId: 'new' })
  await assert.rejects(f.runtimeFetch(f.endpoint, f.endpoint.httpBase + 'read/session'), /device_target_changed/)
  assert.equal(calls, 1)
})

test('queue HTTP reads require explicit support, reject writes and preserve the complete snapshot', async t => {
  const f = fixture(t)
  const result = { sessionId: 's', eventSeq: 20, queue: { paused: true, messages: [{ id: 'm', text: '正文'.repeat(400_000), attachments: [] }] } }
  let calls = 0
  let response: unknown = result
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ target: f.identity, result: response }) })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/queue', { sessionId: 's', action: 'get' }), /session_reads_unavailable/)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 256 * 1024 * 1024, queue: true })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/queue', { sessionId: 's', action: 'add', text: 'write' }), /session_reads_unavailable/)
  assert.equal(calls, 0)
  assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/queue', { sessionId: 's', action: 'get' }), result)
  response = { ...result, sessionId: 'other' }
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/queue', { sessionId: 's', action: 'get' }), /session_read_failed/)
})

test('state detail reads need negotiation and validate their session and complete field shapes', async t => {
  const f = fixture(t)
  let result: unknown = { sessionId: 's', eventSeq: 2, state: { files: [], tasks: [], plan: [], resourceIds: [], resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} } } }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ target: f.identity, result }))
  assert.equal(f.service.stateAvailable(), false)
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/state/get', { sessionId: 's' }), /session_reads_unavailable/)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 256 * 1024 * 1024, state: 1 })
  assert.equal(f.service.stateAvailable(), true)
  assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/state/get', { sessionId: 's' }), result)
  result = { sessionId: 's', eventSeq: 2, state: { files: [] } }
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/state/get', { sessionId: 's' }), /session_read_failed/)
  f.service.detach()
  assert.equal(f.service.stateAvailable(), false)
})
