/**
 * [INPUT]: 依赖真实正文读取器、可信端点请求和可控 HTTP 流。
 * [OUTPUT]: 验证大历史、换票、断流恢复、撤销、总期限及写入不重放。提醒读取绑定单独协商的设备能力。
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

test('session reads recover once from a network interruption or an offline route using a fresh ticket', async t => {
  for (const failure of ['network', 'offline']) await t.test(failure, async t => {
    const f = fixture(t)
    const tickets: (string | null)[] = []
    t.mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => {
      tickets.push(new Headers(init?.headers).get('Authorization'))
      if (tickets.length === 1) {
        f.setCurrent({ ...f.endpoint, token: 'renewed' })
        if (failure === 'network') throw new TypeError('Failed to fetch')
        return Response.json({ error: { code: 'device_offline', message: 'offline' } }, { status: 503 })
      }
      return Response.json({ target: f.identity, result: { session: { id: 's' } } })
    })
    await f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' })
    assert.deepEqual(tickets, ['Bearer old', 'Bearer renewed'])
    assert.equal(f.diagnostics.at(-1)?.event, 'complete')
  })
})

test('retry shares the original deadline and never replays a write or an authorization failure', async t => {
  const f = fixture(t)
  let mode = 'network'
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'network') throw new TypeError('Failed to fetch')
    return Response.json({ error: { code: 'authorization_state_unavailable' } }, { status: 503 })
  })
  const options = { signal: new AbortController().signal, maxBytes: 1024, timeoutMs: 50, check() {}, failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge }
  await assert.rejects(f.readRuntimeResult(f.endpoint, 'read/session', {}, options), { name: 'TimeoutError' })
  assert.equal(fetch.mock.callCount(), 1)
  await assert.rejects(f.readRuntimeResult(f.endpoint, 'write/resource', {}, options), TypeError)
  assert.equal(fetch.mock.callCount(), 2)
  mode = 'authorization'
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /authorization_state_unavailable/)
  assert.equal(fetch.mock.callCount(), 3)
})

test('a session read reports a persistent network failure after one retry', async t => {
  const f = fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /remote_access_unavailable/)
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(f.diagnostics.at(-1)?.reason, 'network_error')
})

test('a retry keeps the original read parameters and respects the caller’s cancellation reason', async t => {
  const f = fixture(t)
  const controller = new AbortController()
  const options = { signal: controller.signal, maxBytes: 1024, check() {}, failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge }
  const body = { method: '_monkeyai/session/messages', params: { sessionId: 'initial' } }
  const requests: unknown[] = []
  const reason = new Error('workbench closed')
  t.mock.method(globalThis, 'fetch', async (_: unknown, init?: RequestInit) => {
    requests.push(init?.body)
    if (requests.length === 1) {
      body.params.sessionId = 'changed'
      throw new TypeError('Failed to fetch')
    }
    if (requests.length === 2) return Response.json({ target: f.identity, result: {} })
    setTimeout(() => controller.abort(reason), 0)
    throw new TypeError('Failed to fetch')
  })
  await f.readRuntimeResult(f.endpoint, 'read/session', body, options)
  assert.equal(requests[1], requests[0])
  await assert.rejects(f.readRuntimeResult(f.endpoint, 'read/session', body, options), error => error === reason)
  assert.equal(requests.length, 3)
})

test('an interrupted partial body preserves the byte count and is not replayed', async t => {
  const f = fixture(t)
  let body!: ReadableStreamDefaultController<Uint8Array>
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { body = controller; controller.enqueue(new Uint8Array([123])) },
  })))
  const pending = f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' })
  const rejected = assert.rejects(pending, /remote_access_unavailable/)
  await new Promise(resolve => setImmediate(resolve))
  body.error(new TypeError('connection lost'))
  await rejected
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(f.diagnostics.at(-1)?.stage, 'body')
  assert.equal(f.diagnostics.at(-1)?.bytes, 1)
})

test('a replacement connection cannot receive a retry for the previous target', async t => {
  const f = fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    f.setCurrent({ ...f.endpoint, connectionId: randomUUID() })
    throw new TypeError('Failed to fetch')
  })
  await assert.rejects(f.service.request(f.agent, '_monkeyai/session/messages', { sessionId: 's' }), /device_target_changed/)
  assert.equal(fetch.mock.callCount(), 1)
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

test('独立设备协商会话提醒，换目标和断线时拒绝消费旧结果', async t => {
  const f = fixture(t)
  assert.equal(f.service.remindersAvailable(), false)
  await assert.rejects(f.service.readReminders(f.agent), /session_reads_unavailable/)
  f.service.attach(f.agent, f.endpoint, {version: 1, maxBytes: 4096}, {version: 1})
  assert.equal(f.service.remindersAvailable(), true)
  const result = {items: [{id:'aaaaaaaa', sessionId:'chat', prompt:'任务', rule:'once', next:1, stopped:false}], unreadable:0}
  let target = f.identity
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(String(url), f.endpoint.httpBase + 'read/session')
    assert.deepEqual(JSON.parse(String(init.body)), {method:'_monkeyai/session/reminders', params:{}})
    return Response.json({target, result})
  })
  assert.deepEqual(await f.service.readReminders(f.agent), result)
  target = {...target, machineId: randomUUID()}
  await assert.rejects(f.service.readReminders(f.agent), /device_target_changed/)
  f.service.detach()
  assert.equal(f.service.remindersAvailable(), false)
})

test('云电脑计划通过数据通道读取，变更只发给当前设备的控制连接', async t => {
  const f = fixture(t)
  const requests: string[] = []
  const run = {id:'r', plan:'p', name:'提醒', due:1, started:0, status:'queued', session:'', detail:'', manual:false}
  const plan = {id:'p', revision:1, enabled:true, next:1, newChat:true, name:'提醒', prompt:'执行', project:'', rule:'daily', clock:'09:00', zone:'UTC', model:'', effort:'default', notice:'all'}
  const valid: Record<string,unknown> = {list:[plan], calendar:[{plan:'p',due:1,run}], runs:[run], preview:0, attachmentPreviews:{attachment:'preview'}}
  let result: unknown
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).method)
    return Response.json({target: f.identity, result})
  })
  for (const name of ['list', 'calendar', 'runs', 'preview', 'attachmentPreviews']) {
    result = valid[name]
    assert.deepEqual(await f.service.scheduleRequest(f.agent, name, {}),result)
    assert.equal(requests.at(-1), '_monkeyai/schedules/' + name)
  }
  for (const [method,invalid] of [
    ['list',{}], ['list',[null]], ['list',[{...plan, attachments:[{name:'附件'}]}]], ['list',[{...plan, zone:'invalid/zone'}]],
    ['runs',[{...run, session:{}}]], ['calendar',[{plan:'p',due:'1'}]], ['calendar',[{plan:'p',due:1,run:{}}]],
    ['preview',[]], ['preview',-1], ['attachmentPreviews',[]], ['attachmentPreviews',{key:42}],
  ] as const) {
    result = invalid
    await assert.rejects(f.service.scheduleRequest(f.agent,method,{}), /session_read_failed/)
  }
  assert.equal(f.calls.length, 0)
  await f.service.scheduleRequest(f.agent, 'save', {id:'cloud'})
  assert.deepEqual(f.calls, [['_monkeyai/schedules/save', {id:'cloud'}]])
  f.service.detach()
  await assert.rejects(f.service.scheduleRequest(f.agent, 'run', {}), /session_reads_unavailable/)
  assert.equal(f.calls.length, 1)
})
