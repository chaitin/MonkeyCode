/**
 * [INPUT]: 依赖真实正文读取器、可信端点请求和可控 HTTP 流。
 * [OUTPUT]: 验证大历史、换票、撤销、票据和正文超时与诊断关联及隔离。
 * [POS]: 数据通道客户端回归；本机 ACP 与远程能力协商分别验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import type { HostApi, SessionReadDiagnostic } from '@monkeyai/host-bridge'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(t: TestContext, hostOverrides: Partial<HostApi> = {}) {
  const identity = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/api/v1/endpoints/device/proxy/', token: 'old', connectionId: randomUUID(), target: { ...identity, name: 'Win', transport: 'relay' } }
  let current: RuntimeEndpoint | null = endpoint
  const diagnostics: SessionReadDiagnostic[] = []
  const loader = createSourceLoader({ '@/services/host': { host: { getRuntimeEndpoint: async () => current, reportSessionRead: async (entry: SessionReadDiagnostic) => { diagnostics.push(entry) }, ...hostOverrides } } })
  const { ClientSessionReads } = loader.load(loader.source('services/acp/session-reads.ts')) as typeof import('../src/services/acp/session-reads')
  const { runtimeFetch } = loader.load(loader.source('services/host/runtime-fetch.ts')) as typeof import('../src/services/host/runtime-fetch')
  const { readRuntimeResult } = loader.load(loader.source('services/host/runtime-read.ts')) as typeof import('../src/services/host/runtime-read')
  const service = new ClientSessionReads()
  const calls: unknown[] = []
  const agent = { request: async (method: string, params: unknown) => { calls.push([method, params]); return { local: true } } } as unknown as ClientContext
  service.attach(agent, endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  t.after(() => service.detach())
  return { service, agent, endpoint, identity, calls, diagnostics, runtimeFetch, readRuntimeResult, setCurrent: (value: typeof current) => { current = value } }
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
    const body = JSON.parse(String(init?.body))
    assert.equal(body.params._meta.requestId, f.diagnostics[0].requestId)
    assert.deepEqual({ ...body, params: { ...body.params, _meta: undefined } }, { method: '_monkeyai/session/messages', params: { sessionId: 's', _meta: undefined } })
    let offset = 0
    return new Response(new ReadableStream({ pull(controller) {
      if (offset === data.length) { controller.close(); return }
      const end = Math.min(data.length, offset + 16381)
      controller.enqueue(data.slice(offset, end)); offset = end
    } }))
  })
  assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), result)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.diagnostics.filter(entry => entry.event === 'stage').map(entry => entry.stage), ['endpoint', 'headers', 'body', 'parse', 'validate'])
  assert.equal(f.diagnostics.at(-1)?.event, 'complete')
  assert.equal(f.diagnostics.at(-1)?.bytes, data.byteLength)
  assert.equal(f.diagnostics.at(-1)?.status, 200)
  assert.equal(new Set(f.diagnostics.map(entry => entry.requestId)).size, 1)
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
  assert.equal(f.diagnostics.at(-1)?.event, 'failed')
  assert.equal(f.diagnostics.at(-1)?.stage, 'validate')
  assert.equal(f.diagnostics.at(-1)?.reason, 'invalid_response')
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 16 })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /session_read_too_large/)
})

test('the read deadline covers a stalled endpoint IPC and a late ticket cannot dispatch fetch', { timeout: 3000 }, async t => {
  let release!: (value: RuntimeEndpoint) => void
  const pendingEndpoint = new Promise<RuntimeEndpoint>(resolve => { release = resolve })
  const f = fixture(t, { getRuntimeEndpoint: () => pendingEndpoint })
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('must not fetch') })
  const stages: string[] = []
  await assert.rejects(f.readRuntimeResult(f.endpoint, 'read/session', {}, {
    signal: new AbortController().signal, maxBytes: 1024, timeoutMs: 20, check() {},
    failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge, progress: value => stages.push(value.stage),
  }), { name: 'TimeoutError' })
  release(f.endpoint)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(stages, ['endpoint'])
})

test('disconnect cancels a stalled endpoint IPC without sending a late request', { timeout: 3000 }, async t => {
  let release!: (value: RuntimeEndpoint) => void, started!: () => void
  const pendingEndpoint = new Promise<RuntimeEndpoint>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { started = resolve })
  const f = fixture(t, { getRuntimeEndpoint: () => { started(); return pendingEndpoint } })
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('must not fetch') })
  const pending = f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' })
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  await entered
  f.service.detach()
  await rejected
  release(f.endpoint)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(f.diagnostics.at(-1)?.reason, 'cancelled')
  assert.equal(f.diagnostics.at(-1)?.stage, 'endpoint')
})

test('stalled endpoint reports slow progress then timeout and stops reporting after failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let started!: () => void
  const entered = new Promise<void>(resolve => { started = resolve })
  const f = fixture(t, { getRuntimeEndpoint: () => { started(); return new Promise(() => {}) } })
  const pending = f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' })
  const rejected = assert.rejects(pending, { name: 'TimeoutError' })
  await entered
  t.mock.timers.tick(10_000)
  assert.equal(f.diagnostics.at(-1)?.event, 'slow')
  assert.equal(f.diagnostics.at(-1)?.stage, 'endpoint')
  t.mock.timers.tick(110_000)
  await rejected
  assert.equal(f.diagnostics.at(-1)?.reason, 'timeout')
  const count = f.diagnostics.length
  t.mock.timers.tick(10_000)
  assert.equal(f.diagnostics.length, count)
})

test('a body timeout keeps its cause when Chromium rejects the stream with AbortError', async t => {
  const f = fixture(t)
  let reading!: () => void
  const started = new Promise<void>(resolve => { reading = resolve })
  t.mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => new Response(new ReadableStream({
    start(controller) {
      const fail = () => controller.error(new DOMException('BodyStreamBuffer was aborted', 'AbortError'))
      init!.signal!.addEventListener('abort', fail, { once: true })
      controller.enqueue(new TextEncoder().encode('{'))
    },
    pull() { reading() },
  })))
  const pending = f.readRuntimeResult(f.endpoint, 'read/session', {}, {
    signal: new AbortController().signal, maxBytes: 1024, timeoutMs: 30, check() {},
    failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge,
  })
  const rejected = assert.rejects(pending, { name: 'TimeoutError', message: ErrorCode.sessionReadFailed })
  await started
  await rejected
})

test('slow body diagnostics report received bytes and stop when the response completes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = fixture(t)
  let body!: ReadableStreamDefaultController<Uint8Array>, started!: () => void
  const reading = new Promise<void>(resolve => { started = resolve })
  const result = { session: { id: 's' }, messages: ['PRIVATE_BODY'] }
  const data = new TextEncoder().encode(JSON.stringify({ target: f.identity, result }))
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start(controller) { body = controller }, pull() { started() } })))
  const pending = f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' })
  await reading
  body.enqueue(data.slice(0, 10))
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(10_000)
  assert.equal(f.diagnostics.at(-1)?.event, 'slow')
  assert.equal(f.diagnostics.at(-1)?.stage, 'body')
  assert.equal(f.diagnostics.at(-1)?.bytes, 10)
  body.enqueue(data.slice(10)); body.close()
  assert.deepEqual(await pending, result)
  const count = f.diagnostics.length
  t.mock.timers.tick(10_000)
  assert.equal(f.diagnostics.length, count)
  assert.equal(f.diagnostics.at(-1)?.bytes, data.byteLength)
  assert.doesNotMatch(JSON.stringify(f.diagnostics), /PRIVATE_BODY/)
})

test('request metadata is preserved without mutation and raw remote errors stay out of diagnostics', async t => {
  const f = fixture(t)
  const params = { sessionId: 's', _meta: { source: 'caller', requestId: 'old' } }
  t.mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    assert.equal(body.params._meta.source, 'caller')
    assert.equal(body.params._meta.requestId, f.diagnostics[0].requestId)
    assert.notEqual(body.params._meta.requestId, params._meta.requestId)
    return Response.json({ error: { code: -32603, message: 'PRIVATE_PATH SECRET_TOKEN', data: { text: 'PRIVATE_BODY' } } }, { status: 500 })
  })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', params), /PRIVATE_PATH/)
  assert.deepEqual(params._meta, { source: 'caller', requestId: 'old' })
  assert.equal(f.diagnostics.at(-1)?.reason, 'http_error')
  assert.equal(f.diagnostics.at(-1)?.status, 500)
  assert.doesNotMatch(JSON.stringify(f.diagnostics), /PRIVATE_|SECRET_/)
})

test('missing, throwing and rejecting diagnostic hosts do not affect reads', async t => {
  for (const reportSessionRead of [undefined, () => { throw new Error('host unavailable') }, async () => { throw new Error('log unavailable') }]) {
    const f = fixture(t, { reportSessionRead })
    const result = { session: { id: 's' } }
    t.mock.method(globalThis, 'fetch', async () => Response.json({ target: f.identity, result }))
    assert.deepEqual(await f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), result)
  }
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

test('runtime fetch honors explicit signal overrides on a Request', async t => {
  const f = fixture(t)
  const aborted = new AbortController()
  aborted.abort()
  const request = new Request(f.endpoint.httpBase + 'read/session', { signal: aborted.signal })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  for (const init of [undefined, { signal: undefined }]) await assert.rejects(f.runtimeFetch(f.endpoint, request, init), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 0)
  for (const signal of [null, new AbortController().signal]) {
    assert.equal(await (await f.runtimeFetch(f.endpoint, request, { signal })).text(), 'ok')
    assert.equal(fetch.mock.calls.at(-1)?.arguments[1]?.signal, signal)
  }
  assert.equal(fetch.mock.callCount(), 2)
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
