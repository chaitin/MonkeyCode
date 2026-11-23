/**
 * [INPUT]: 依赖真实恢复协调器、可控存储与执行端请求替身。
 * [OUTPUT]: 已确认的创建失败按回执签收，未知结果继续保留。验证提交预算、持久化顺序、终态防回退、断线恢复、目标隔离及取消回执校验。
 * [POS]: 控制端操作恢复的行为回归；不以请求重放模拟恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { deviceKey, type DeviceTarget, type OperationRecord } from '@monkeyai/protocol'
import type { ClientOperation, OperationStorage } from '../src/services/acp/operation-storage'
import { createSourceLoader } from './helpers/load-source.ts'

const target: DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
const support = { version: 1, methods: ['session/new', '_monkeyai/session/queue'], queueActions: ['add', 'sendNow'] }
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
async function settle() { for (let i = 0; i < 15; i++) await tick() }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }

class MemoryStorage implements OperationStorage {
  records = new Map<string, ClientOperation>()
  beforeWrite: () => Promise<void> = async () => {}
  async list(target: DeviceTarget) { return [...this.records.values()].filter(value => deviceKey(value.target) === deviceKey(target)).map(value => structuredClone(value)) }
  async put(entry: ClientOperation) { await this.beforeWrite(); this.records.set(entry.key, structuredClone(entry)) }
  async remove(key: string) { this.records.delete(key) }
}

function fixture(t: TestContext, storage = new MemoryStorage()) {
  const loader = createSourceLoader({})
  const { ClientOperations } = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  const operations = new ClientOperations(storage)
  t.after(() => operations.detach())
  return { storage, operations }
}

function confirmed(entry: ClientOperation, sessionId = 'restored-session'): OperationRecord {
  return { version: 1, operationId: entry.operationId, method: entry.method, target: entry.target, requestDigest: 'a'.repeat(64), state: 'completed', sessionId, acceptedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), result: { sessionId } }
}

function completedUpload(uploadId: string, sessionId = 'session') {
  const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
  return { uploadId, sessionId, name: 'photo.png', size: 3, sha256: 'a'.repeat(64), target: identity, offset: 3, state: 'completed', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), fileRef: { ...identity, sessionId, path: `.monkeyai/uploads/upload-${uploadId}/content.png` } }
}

test('design commands for different nodes can run together while a repeated node stays pending', async t => {
  const f = fixture(t), pending = deferred<unknown>(), calls: string[] = []
  const prepared = new Map<string, string>()
  const method = '_monkeyai/capabilities/invoke'
  const connection = f.operations.attach(target, { version: 1, methods: [method] }, async (_method, params) => {
    const nodeId = String((params.arguments as { nodeId: string }).nodeId)
    assert.equal((params._meta as { operationId: string }).operationId, prepared.get(nodeId))
    assert.ok([...f.storage.records.values()].some(entry => entry.operationId === prepared.get(nodeId)))
    calls.push(nodeId)
    await pending.promise
    const entry = [...f.storage.records.values()].find(entry => entry.operationId === prepared.get(nodeId))!
    return { ...confirmed(entry, 'session'), result: { server: params.server, sessionId: params.sessionId, tool: params.tool, value: { value: {} } } }
  })
  const params = (nodeId: string) => ({ server: 'monkeyai-design', sessionId: 'session', tool: 'canvas_generate_media', expectedRevision: 7, arguments: { nodeId } })
  const first = f.operations.execute(connection, method, params('one'), undefined, id => { prepared.set('one', id) })
  const second = f.operations.execute(connection, method, params('two'), undefined, id => { prepared.set('two', id) })
  await settle()
  assert.deepEqual(calls, ['one', 'two'])
  await assert.rejects(f.operations.execute(connection, method, params('one')), /operation_pending/)
  pending.resolve({})
  await Promise.all([first, second])
})

test('upload completion survives a lost response and reconnect only queries the original operation', async t => {
  const f = fixture(t), uploadId = randomUUID()
  const methods = { ...support, methods: [...support.methods, '_monkeyai/uploads/complete'] }
  let completions = 0
  const connection = f.operations.attach(target, methods, async () => { completions++; f.operations.detach(); throw new Error('connection closed') })
  await assert.rejects(f.operations.execute(connection, '_monkeyai/uploads/complete', { sessionId: 'session', uploadId }), /outcome_unknown/)
  const entry = [...f.storage.records.values()][0]
  const reopened = fixture(t, f.storage), queries: string[] = []
  reopened.operations.attach(target, methods, async (method, params) => {
    queries.push(method)
    assert.equal(params.operationId, entry.operationId)
    return { ...confirmed(entry, 'session'), result: completedUpload(uploadId) }
  })
  await settle()
  assert.equal(completions, 1)
  assert.deepEqual(queries, ['_monkeyai/operations/get'])
  assert.equal(reopened.operations.getSnapshot().entries[0].state, 'completed')
  assert.deepEqual(reopened.operations.getSnapshot().entries[0].result, [...f.storage.records.values()][0].result)
})

test('different upload slots can finish concurrently while the same slot stays protected', async t => {
  const f = fixture(t), first = randomUUID(), second = randomUUID(), gate = deferred<void>()
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, '_monkeyai/uploads/complete'] }, async (_method, params) => {
    await gate.promise
    return completedUpload(String(params.uploadId))
  })
  const a = f.operations.execute(connection, '_monkeyai/uploads/complete', { sessionId: 'session', uploadId: first })
  const b = f.operations.execute(connection, '_monkeyai/uploads/complete', { sessionId: 'session', uploadId: second })
  await settle()
  assert.equal(f.storage.records.size, 2)
  await assert.rejects(f.operations.execute(connection, '_monkeyai/uploads/complete', { sessionId: 'session', uploadId: first }), /operation_pending/)
  gate.resolve()
  const results = await Promise.all([a, b])
  for (const result of results) await f.operations.acknowledge(result)
  assert.equal(f.storage.records.size, 0)
})

test('an upload receipt for another device or session never becomes a completed client operation', async t => {
  const f = fixture(t), uploadId = randomUUID()
  const invalid = completedUpload(uploadId)
  invalid.fileRef.machineId = randomUUID()
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, '_monkeyai/uploads/complete'] }, async method => {
    if (method === '_monkeyai/operations/get') {
      const entry = [...f.storage.records.values()][0]
      return { ...confirmed(entry, 'session'), result: invalid }
    }
    return invalid
  })
  await assert.rejects(f.operations.execute(connection, '_monkeyai/uploads/complete', { sessionId: 'session', uploadId }), /outcome_unknown/)
  assert.equal(f.operations.getSnapshot().entries[0].state, 'outcome_unknown')
  assert.equal(f.operations.getSnapshot().entries[0].result, undefined)
})

test('a mutation cannot reach the device before the durable write finishes; UI consumption removes its record', async t => {
  const f = fixture(t), gate = deferred<void>()
  f.storage.beforeWrite = () => gate.promise
  const requests: string[] = []
  const connection = f.operations.attach(target, support, async method => { requests.push(method); return { sessionId: 'created-session' } })
  const pending = f.operations.execute(connection, 'session/new', { cwd: '' }, { text: 'first task', attachments: [], messageId: randomUUID() })
  await settle()
  assert.deepEqual(requests, [])
  gate.resolve()
  const result = await pending
  assert.deepEqual(requests, ['session/new'])
  assert.equal(f.storage.records.size, 1)
  assert.equal([...f.storage.records.values()][0].context?.text, 'first task')
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }), /operation_pending/)
  await f.operations.acknowledge(result)
  assert.equal(f.storage.records.size, 0)
})

test('storage failure prevents the request instead of silently sending an untracked mutation', async t => {
  const f = fixture(t)
  f.storage.beforeWrite = async () => { throw new Error('disk full') }
  let calls = 0
  const connection = f.operations.attach(target, support, async () => { calls++; return {} })
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }), /operation_storage_unavailable/)
  assert.equal(calls, 0)
  assert.equal(f.operations.getSnapshot().storageError, 'Error: disk full')
})

test('opening with unreadable records reports the cause and retry actually reloads storage without sending', async t => {
  const f = fixture(t)
  let available = false, reads = 0, requests = 0
  f.storage.list = async () => {
    reads++
    if (!available) throw Object.assign(new Error('Internal error opening backing store'), { name: 'UnknownError', stack: 'PRIVATE STACK' })
    return []
  }
  const connection = f.operations.attach(target, support, async () => { requests++; return { sessionId: 'new' } })
  await settle()
  assert.equal(f.operations.getSnapshot().error, 'operation_storage_unavailable')
  assert.equal(f.operations.getSnapshot().storageError, 'UnknownError: Internal error opening backing store')
  assert.equal(f.operations.getSnapshot().entries.length, 0)
  const before = reads
  await f.operations.refresh()
  assert.equal(reads, before + 1)
  assert.equal(f.operations.getSnapshot().error, 'operation_storage_unavailable')
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }), /operation_storage_unavailable/)
  assert.equal(requests, 0)
  available = true
  await f.operations.refresh()
  assert.equal(f.operations.getSnapshot().error, null)
  assert.equal(f.operations.getSnapshot().storageError, undefined)
  assert.equal(requests, 0)
  await f.operations.execute(connection, 'session/new', { cwd: '' })
  assert.equal(requests, 1)
})

test('存储恢复时仍在等待应答的请求继续等待原请求', async t => {
  const f = fixture(t), sent = deferred<void>(), response = deferred<unknown>()
  const requests: string[] = []
  const connection = f.operations.attach(target, support, async method => {
    requests.push(method)
    if (method !== 'session/new') throw new Error('unexpected request')
    sent.resolve()
    return response.promise
  })
  const creation = f.operations.execute(connection, 'session/new', { cwd: '' })
  await sent.promise
  f.storage.beforeWrite = async () => { throw new Error('disk full') }
  await assert.rejects(f.operations.execute(connection, '_monkeyai/session/queue', { action: 'add', sessionId: 'other' }), /operation_storage_unavailable/)
  f.storage.beforeWrite = async () => {}
  await f.operations.refresh()
  assert.equal(f.operations.getSnapshot().entries[0].state, 'pending')
  assert.equal(f.operations.getSnapshot().entries[0].needsAttention, undefined)
  response.resolve({ sessionId: 'created' })
  assert.deepEqual(await creation, { sessionId: 'created' })
  assert.deepEqual(requests, ['session/new'])
})

test('an oversized remote message is rejected before journaling and leaves the slot reusable', async t => {
  const f = fixture(t), requests: string[] = []
  const connection = f.operations.attach(target, support, async method => { requests.push(method); return { sessionId: 'session' } })
  const params = { sessionId: 'session', id: randomUUID(), action: 'add', text: '中'.repeat(360_000) }
  await assert.rejects(f.operations.execute(connection, '_monkeyai/session/queue', params), /remote_request_too_large/)
  assert.equal(f.storage.records.size, 0)
  assert.deepEqual(requests, [])
  assert.equal(params.text.length, 360_000, 'the caller retains the original input')
  await f.operations.execute(connection, '_monkeyai/session/queue', { ...params, text: 'shortened input' })
  assert.deepEqual(requests, ['_monkeyai/session/queue'])
})

test('a created session remains recoverable when its first message cannot be submitted', async t => {
  const f = fixture(t)
  const connection = f.operations.attach(target, support, async () => ({ sessionId: 'created-session' }))
  const result = await f.operations.execute(connection, 'session/new', { cwd: '' }, { text: 'keep this first message', attachments: [], messageId: randomUUID() })
  assert.equal(f.operations.getSnapshot().entries[0].needsAttention, undefined)
  await f.operations.recover(result)
  const saved = [...f.storage.records.values()][0]
  assert.equal(saved.needsAttention, true)
  assert.equal(saved.sessionId, 'created-session')
  assert.equal(saved.context?.text, 'keep this first message')
})

test('reopening after a lost response queries the original ID and retains the first message without resending', async t => {
  const f = fixture(t)
  let mutations = 0
  const connection = f.operations.attach(target, support, async () => { mutations++; f.operations.detach(); throw new Error('connection closed') })
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }, { text: 'unsent first message', attachments: [], messageId: randomUUID() }), /outcome_unknown/)
  const entry = [...f.storage.records.values()][0]
  const reopened = fixture(t, f.storage)
  const readRecords = f.storage.list.bind(f.storage)
  f.storage.list = async () => { throw new Error('storage unavailable') }
  const queries: string[] = []
  reopened.operations.attach(target, support, async (method, params) => {
    queries.push(method)
    assert.equal(params.operationId, entry.operationId)
    return confirmed(entry)
  })
  await settle()
  assert.equal(reopened.operations.getSnapshot().error, 'operation_storage_unavailable')
  f.storage.list = readRecords
  await reopened.operations.refresh()
  assert.equal(mutations, 1)
  assert.deepEqual(queries, ['_monkeyai/operations/get'])
  const recovered = reopened.operations.getSnapshot().entries[0]
  assert.equal(recovered.sessionId, 'restored-session')
  assert.equal(recovered.state, 'completed')
  assert.equal(recovered.context?.text, 'unsent first message')
  assert.equal(recovered.needsAttention, true)
})

test('displaying a confirmed creation failure consumes only its own record', async t => {
  const f = fixture(t)
  const connection = f.operations.attach(target, support, async (method, params) => {
    if (method === 'session/new') throw new Error('response lost')
    const entry = f.operations.getSnapshot().entries.find(entry => entry.operationId === params.operationId)!
    return { ...confirmed(entry), state: 'failed', result: undefined, sessionId: undefined, error: { code: -32602, message: 'denied' } }
  })
  const create = () => f.operations.execute(connection, 'session/new', { cwd: '' }).catch(error => error)
  const first = await create()
  const second = await create()
  assert.ok(first instanceof Error && second instanceof Error)
  assert.equal(first.message, 'denied')
  assert.equal(second.message, 'denied')
  const [firstEntry, secondEntry] = f.operations.getSnapshot().entries
  await f.operations.acknowledge(second)
  assert.ok(f.storage.records.has(firstEntry.key))
  assert.ok(!f.storage.records.has(secondEntry.key))
  await f.operations.acknowledge(first)
  assert.equal(f.storage.records.size, 0)
})

test('an unknown result blocks another click until the user has inspected and dismissed it', async t => {
  const f = fixture(t)
  let mutations = 0
  const connection = f.operations.attach(target, support, async method => {
    if (method !== '_monkeyai/operations/get') { mutations++; throw new Error('response lost') }
    const entry = [...f.storage.records.values()][0]
    return { ...confirmed(entry), state: 'outcome_unknown', result: undefined, error: { code: -32602, message: 'unknown', data: { reason: 'outcome_unknown' } } }
  })
  const failure = await f.operations.execute(connection, 'session/new', { cwd: '' }).catch(error => error)
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /outcome_unknown/)
  await f.operations.acknowledge(failure)
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }), /operation_pending/)
  assert.equal(mutations, 1)
  assert.equal(f.operations.getSnapshot().entries[0].state, 'outcome_unknown')
  await f.operations.forget(f.operations.getSnapshot().entries[0].operationId)
  assert.equal(f.storage.records.size, 0)
})

test('a changed target cannot consume an old reply or submit with the old connection', async t => {
  const f = fixture(t), gate = deferred<unknown>()
  const old = f.operations.attach(target, support, () => gate.promise)
  const pending = f.operations.execute(old, 'session/new', { cwd: '' })
  await settle()
  const rejected = assert.rejects(pending, /outcome_unknown/)
  f.operations.attach({ ...target, machineId: randomUUID() }, support, async () => ({}))
  gate.resolve({ sessionId: 'old-session' })
  await rejected
  await settle()
  assert.equal(f.operations.getSnapshot().entries.length, 0)
  assert.equal([...f.storage.records.values()][0].state, 'pending')
  await assert.rejects(f.operations.execute(old, 'session/new', { cwd: '' }), /device_target_changed/)
})

test('a late completion storage failure cannot pollute the next device snapshot', async t => {
  const gate = deferred<void>()
  const storage = new class extends MemoryStorage {
    override async put(entry: ClientOperation) {
      if (entry.state === 'completed') { await gate.promise; throw new Error('disk full') }
      await super.put(entry)
    }
  }()
  const f = fixture(t, storage)
  const connection = f.operations.attach(target, support, async () => ({ sessionId: 'old-session' }))
  const pending = f.operations.execute(connection, 'session/new', { cwd: '' })
  await settle()
  f.operations.attach({ ...target, machineId: randomUUID() }, support, async () => ({}))
  await settle()
  const failed = assert.rejects(pending, /outcome_unknown/)
  gate.resolve()
  await failed
  assert.equal(f.operations.getSnapshot().entries.length, 0)
  assert.equal(f.operations.getSnapshot().error, null)
})

test('an old receipt cannot acknowledge or recover the same operation ID on another device', async t => {
  const f = fixture(t), id = randomUUID()
  const params = { sessionId: 'session', id, action: 'add', text: 'message' }
  const first = f.operations.attach(target, support, async () => ({ sessionId: 'session' }))
  const oldReceipt = await f.operations.execute(first, '_monkeyai/session/queue', params)
  const second = f.operations.attach({ ...target, machineId: randomUUID() }, support, async () => ({ sessionId: 'session' }))
  const receipt = await f.operations.execute(second, '_monkeyai/session/queue', params)
  await f.operations.acknowledge(oldReceipt)
  await f.operations.recover(oldReceipt)
  assert.equal(f.operations.getSnapshot().entries.length, 1)
  assert.equal(f.operations.getSnapshot().entries[0].needsAttention, undefined)
  assert.equal(f.storage.records.size, 2)
  await f.operations.acknowledge(receipt)
  assert.equal(f.storage.records.size, 1)
})

test('a late recovery query cannot recreate a dismissed notice', async t => {
  const f = fixture(t)
  const connection = f.operations.attach(target, support, async () => { f.operations.detach(); throw new Error('lost') })
  await assert.rejects(f.operations.execute(connection, 'session/new', { cwd: '' }), /outcome_unknown/)
  const entry = [...f.storage.records.values()][0], gate = deferred<unknown>()
  f.operations.attach(target, support, () => gate.promise)
  await settle()
  await f.operations.forget(entry.operationId)
  gate.resolve(confirmed(entry))
  await settle()
  assert.equal(f.operations.getSnapshot().entries.length, 0)
  assert.equal(f.storage.records.size, 0)
})

test('a stale running query cannot overwrite a concurrently persisted completion', async t => {
  const completion = deferred<void>(), mutation = deferred<unknown>(), query = deferred<unknown>()
  const storage = new class extends MemoryStorage {
    override async put(entry: ClientOperation) {
      await super.put(entry)
      if (entry.state === 'completed') await completion.promise
    }
  }()
  const f = fixture(t, storage)
  const connection = f.operations.attach(target, support, method => method === '_monkeyai/operations/get' ? query.promise : mutation.promise)
  const pending = f.operations.execute(connection, 'session/new', { cwd: '' })
  await settle()
  const entry = [...storage.records.values()][0]
  const refresh = f.operations.refresh()
  await settle()
  mutation.resolve({ sessionId: 'created-session' })
  await settle()
  query.resolve({ ...confirmed(entry, 'created-session'), state: 'running', result: undefined })
  await settle()
  completion.resolve()
  await Promise.all([pending, refresh])
  assert.equal(storage.records.get(entry.key)?.state, 'completed', 'restart must retain the confirmed terminal result')
  assert.equal(f.operations.getSnapshot().entries[0].state, 'completed')
})

test('queue add keeps its stable message ID and persists a receipt instead of an entire queue', async t => {
  const f = fixture(t)
  const id = randomUUID(), requests: Record<string, unknown>[] = []
  const connection = f.operations.attach(target, support, async (_method, params) => { requests.push(params); return { sessionId: 'session', queue: { messages: [{ text: 'private queue content' }] } } })
  const result = await f.operations.execute(connection, '_monkeyai/session/queue', { sessionId: 'session', id, action: 'add', text: 'hello' })
  assert.equal((requests[0]._meta as { operationId: string }).operationId, id)
  assert.deepEqual([...f.storage.records.values()][0].result, { sessionId: 'session', clientMessageId: id, action: 'add' })
  await f.operations.acknowledge(result)
  assert.equal(f.storage.records.size, 0)
  await assert.rejects(f.operations.execute(connection, '_monkeyai/session/queue', { sessionId: 'session', id, action: 'add', text: 'different input' }), /operation_pending/)
  assert.equal(requests.length, 1)
})

test('a durable approval uses answerId as its operation ID and preserves its interaction version', async t => {
  const f = fixture(t), answerId = randomUUID(), version = randomUUID()
  const requests: Record<string, unknown>[] = []
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, '_monkeyai/session/interaction/answer'] }, async (_method, params) => {
    requests.push(params)
    return { sessionId: 'session', requestId: 'request', interactionVersion: version, answerId, state: 'resolved' }
  })
  const result = await f.operations.execute(connection, '_monkeyai/session/interaction/answer', { sessionId: 'session', requestId: 'request', interactionVersion: version, answerId, response: { outcome: { outcome: 'selected', optionId: 'allow' } } })
  assert.equal((requests[0]._meta as { operationId: string }).operationId, answerId)
  assert.equal([...f.storage.records.values()][0].params.interactionVersion, version)
  await f.operations.acknowledge(result)
  assert.equal(f.storage.records.size, 0)
})

test('an oversized escaped answer is rejected before persistence and can be edited and resubmitted', async t => {
  const f = fixture(t), answerId = randomUUID(), version = randomUUID()
  const requests: string[] = []
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, '_monkeyai/session/interaction/answer'] }, async method => {
    requests.push(method)
    return { sessionId: 'session', requestId: 'request', interactionVersion: version, answerId, state: 'resolved' }
  })
  const response = { answers: [{ header: 'Q', question: 'Q', selected: ['<'.repeat(22_000)] }] }
  const params = { sessionId: 'session', requestId: 'request', interactionVersion: version, answerId, response }
  await assert.rejects(f.operations.execute(connection, '_monkeyai/session/interaction/answer', params), /interaction_answer_too_large/)
  assert.equal(f.storage.records.size, 0)
  assert.deepEqual(requests, [])
  assert.equal(response.answers[0].selected[0].length, 22_000)
  response.answers[0].selected = ['short answer']
  await f.operations.execute(connection, '_monkeyai/session/interaction/answer', params)
  assert.deepEqual(requests, ['_monkeyai/session/interaction/answer'])
})

test('a lost batch delete result is queried without deleting again and preserves partial failures', async t => {
  const f = fixture(t)
  let deletes = 0
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, '_monkeyai/sessions/delete'] }, async () => { deletes++; f.operations.detach(); throw new Error('disconnected') })
  await assert.rejects(f.operations.execute(connection, '_monkeyai/sessions/delete', { sessionIds: ['first', 'second'], deleteWorkspace: false }), /outcome_unknown/)
  const entry = [...f.storage.records.values()][0]
  const reopened = fixture(t, f.storage)
  const result = { deleted: ['first'], failed: [{ sessionId: 'second', reason: 'in use' }] }
  reopened.operations.attach(target, support, async (method, params) => {
    assert.equal(method, '_monkeyai/operations/get')
    assert.equal(params.operationId, entry.operationId)
    return { ...confirmed(entry), sessionId: undefined, result }
  })
  await settle()
  assert.equal(deletes, 1)
  assert.equal(reopened.operations.getSnapshot().entries[0].state, 'completed')
  assert.deepEqual(reopened.operations.getSnapshot().entries[0].result, result)
})

test('cancel records preserve the observed execution and another execution has an independent slot', async t => {
  const f = fixture(t), first = randomUUID(), second = randomUUID()
  const requests: Record<string, unknown>[] = []
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, 'session/cancel'] }, async (_method, params) => {
    requests.push(params)
    return { sessionId: 'session', executionId: (params._meta as { executionId: string }).executionId, matched: false, stopped: false }
  })
  await f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { executionId: first } })
  await f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { executionId: second } })
  assert.deepEqual(requests.map(value => (value._meta as { executionId: string }).executionId), [first, second])
  assert.equal(f.storage.records.size, 2)
})

test('preparation and execution cancellations retain different targets even with equal identifiers', async t => {
  const f = fixture(t), id = randomUUID(), gate = deferred<void>(), requests: Record<string, unknown>[] = []
  const connection = f.operations.attach(target, { ...support, methods: [...support.methods, 'session/cancel'] }, async (_method, params) => {
    requests.push(params)
    await gate.promise
    const meta = params._meta as Record<string, unknown>
    return { sessionId: 'session', ...(meta.preparationId ? { preparationId: meta.preparationId } : { executionId: meta.executionId }), matched: false, stopped: false }
  })
  const preparation = f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { preparationId: id } })
  const execution = f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { executionId: id } })
  await settle()
  assert.equal(f.storage.records.size, 2)
  gate.resolve()
  await Promise.all([preparation, execution])
  assert.equal((requests[0]._meta as Record<string, unknown>).preparationId, id)
  assert.equal((requests[1]._meta as Record<string, unknown>).executionId, id)
})

test('invalid cancellation receipts stay recoverable and never repeat the cancellation', async t => {
  const invalidReceipts: [string, (valid: Record<string, unknown>, key: string) => unknown][] = [
    ['missing result', () => null],
    ['another session', valid => ({ ...valid, sessionId: 'another-session' })],
    ['another target', (valid, key) => ({ ...valid, [key]: randomUUID() })],
    ['wrong target kind', (valid, key) => ({ ...valid, [key]: undefined, [key === 'executionId' ? 'preparationId' : 'executionId']: valid[key] })],
    ['missing matched', valid => ({ ...valid, matched: undefined })],
    ['missing stopped', valid => ({ ...valid, stopped: undefined })],
    ['null stopped', valid => ({ ...valid, stopped: null })],
    ['wrong stopped type', valid => ({ ...valid, stopped: 'true' })],
    ['stopped without matching', valid => ({ ...valid, matched: false, stopped: true })],
  ]
  for (const key of ['executionId', 'preparationId']) {
    for (const [name, invalid] of invalidReceipts) {
      await t.test(`${key}: ${name}`, async t => {
        const f = fixture(t), id = randomUUID(), calls: string[] = []
        const valid = { sessionId: 'session', [key]: id, matched: true, stopped: true }
        const bad = invalid(valid, key)
        let recovered = false
        const connection = f.operations.attach(target, { ...support, methods: [...support.methods, 'session/cancel'] }, async (method, params) => {
          calls.push(method)
          if (method === 'session/cancel') return bad
          assert.equal(method, '_monkeyai/operations/get')
          const entry = [...f.storage.records.values()][0]
          assert.equal(params.operationId, entry.operationId)
          return { ...confirmed(entry, 'session'), result: recovered ? valid : bad }
        })
        await assert.rejects(f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { [key]: id } }), /outcome_unknown/)
        assert.equal(f.operations.getSnapshot().entries[0].state, 'outcome_unknown')
        assert.equal([...f.storage.records.values()][0].result, undefined)
        await f.operations.acknowledge(bad)
        assert.equal(f.storage.records.size, 1, 'an invalid receipt cannot discard the recovery record')
        recovered = true
        await f.operations.refresh()
        assert.deepEqual(calls, ['session/cancel', '_monkeyai/operations/get', '_monkeyai/operations/get'])
        assert.equal(f.operations.getSnapshot().entries[0].state, 'completed')
        assert.deepEqual([...f.storage.records.values()][0].result, valid)
      })
    }
  }
})

test('cancellation receipts preserve stopped, still stopping and unmatched outcomes', async t => {
  for (const key of ['executionId', 'preparationId']) {
    for (const [matched, stopped] of [[true, true], [true, false], [false, false]]) {
      await t.test(`${key}: matched=${matched}, stopped=${stopped}`, async t => {
        const f = fixture(t), id = randomUUID()
        const receipt = { sessionId: 'session', [key]: id, matched, stopped, ...(key === 'preparationId' ? { executionId: randomUUID() } : {}) }
        const connection = f.operations.attach(target, { ...support, methods: [...support.methods, 'session/cancel'] }, async () => receipt)
        const result = await f.operations.execute(connection, 'session/cancel', { sessionId: 'session', _meta: { [key]: id } })
        assert.deepEqual(result, receipt)
        assert.deepEqual([...f.storage.records.values()][0].result, receipt)
        await f.operations.acknowledge(result)
        assert.equal(f.storage.records.size, 0)
      })
    }
  }
})


for (const lostResponse of [false, true]) test(`accepted design commands resolve through queries without replay: lost=${lostResponse}`, async t => {
  const f = fixture(t), method = '_monkeyai/capabilities/invoke'
  let writes = 0, done = false, resolved = false
  const result = { sessionId: 'session', server: 'monkeyai-design', tool: 'canvas_generate_media', value: { value: { generated: true } } }
  const connection = f.operations.attach(target, { version: 1, methods: [method] }, async name => {
    const entry = [...f.storage.records.values()][0]!
    const record = { ...confirmed(entry, 'session'), state: done ? 'completed' : 'running', result: done ? result : undefined }
    if (name === method) { writes++; if (lostResponse) throw new Error('acceptance response lost') }
    else assert.equal(name, '_monkeyai/operations/get')
    return record
  })
  const task = f.operations.execute(connection, method, { server: 'monkeyai-design', tool: 'canvas_generate_media', sessionId: 'session', expectedRevision: 0, arguments: {} }).then(value => { resolved = true; return value })
  await settle()
  assert.equal(resolved, false)
  assert.equal(f.operations.getSnapshot().entries[0]?.state, 'running')
  done = true
  await f.operations.refresh()
  assert.deepEqual(await task, result)
  assert.equal(writes, 1)
  await f.operations.acknowledge(await task)
  assert.equal(f.storage.records.size, 0)
})
