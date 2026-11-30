/**
 * [INPUT]: 依赖真实操作协调器、资源 HTTP 发送器和可控持久存储。
 * [OUTPUT]: 验证落盘先于发送、大正文、小回执、断线只查询及凭据排除。覆盖没有 ETag 的待审回执。
 * [POS]: 资源写入的控制端恢复回归；不会用再次提交模拟恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { DeviceTarget, OperationRecord, RuntimeEndpoint } from '@monkeyai/protocol'
import type { ClientOperation, OperationStorage } from '../src/services/acp/operation-storage'
import { createSourceLoader } from './helpers/load-source.ts'

class MemoryStorage implements OperationStorage {
  entries = new Map<string, ClientOperation>()
  before: () => Promise<void> = async () => {}
  async list() { return [...this.entries.values()].map(value => structuredClone(value)) }
  async put(value: ClientOperation) { await this.before(); this.entries.set(value.key, structuredClone(value)) }
  async remove(key: string) { this.entries.delete(key) }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const target: DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
const support = { version: 1, methods: ['_monkeyai/resources/save', '_monkeyai/resources/skills/create'] }
function fixture(t: TestContext, storage = new MemoryStorage()) {
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/proxy/', token: 'ticket', target }
  const loader = createSourceLoader({ '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint } } })
  const { ClientOperations } = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  const { ClientResourceWrites } = loader.load(loader.source('services/acp/resource-writes.ts')) as typeof import('../src/services/acp/resource-writes')
  const operations = new ClientOperations(storage), writer = new ClientResourceWrites()
  const agent = { request: async () => { throw new Error('unexpected control write') } } as unknown as ClientContext
  writer.attach(agent, endpoint, { version: 1, maxBytes: 64 * 1024 * 1024, kinds: ['rule', 'skill', 'expert'] })
  t.after(() => { operations.detach(); writer.detach() })
  return { operations, writer, agent, storage, endpoint }
}

test('large resource content is durable before HTTP submission and only a small receipt is retained as the result', async t => {
  const f = fixture(t), resourceId = randomUUID(), content = '规则👋'.repeat(300_000)
  let release!: () => void
  const persisted = new Promise<void>(resolve => { release = resolve })
  f.storage.before = () => persisted
  let sent = 0
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    sent++
    assert.equal(String(url), 'https://relay.test/proxy/write/resource')
    const request = JSON.parse(String(init?.body))
    assert.equal(request.params.input.content, content)
    const record = [...f.storage.entries.values()][0]
    assert.equal(record.operationId, request.params._meta.operationId)
    assert.equal(record.state, 'pending')
    return Response.json({ target: { serverId: target.serverId, userId: target.userId, machineId: target.machineId }, result: { kind: 'rule', resourceId, etag: '"3"' } })
  })
  const connection = f.operations.attach(target, support, (method, params) => f.writer.submit(f.agent, method, params))
  const saving = f.operations.execute(connection, '_monkeyai/resources/save', { kind: 'rule', input: { name: 'large rule', content } })
  await tick()
  assert.equal(sent, 0)
  release()
  const receipt = await saving
  assert.equal(sent, 1)
  assert.deepEqual(receipt, { kind: 'rule', resourceId, etag: '"3"' })
  const entry = [...f.storage.entries.values()][0]
  assert.equal(entry.state, 'completed')
  assert.ok(JSON.stringify(entry.result).length < 200)
  await f.operations.acknowledge(receipt)
  assert.equal(f.storage.entries.size, 0)
})

test('lost resource confirmation is recovered by querying its original operation without another write', async t => {
  const f = fixture(t), resourceId = randomUUID()
  let writes = 0
  const connection = f.operations.attach(target, support, async () => { writes++; f.operations.detach(); throw new Error('connection closed') })
  await assert.rejects(f.operations.execute(connection, '_monkeyai/resources/save', { kind: 'rule', input: { name: 'saved', content: 'body' } }), /outcome_unknown/)
  const entry = [...f.storage.entries.values()][0], next = fixture(t, f.storage), queries: string[] = []
  next.operations.attach(target, support, async (method, params) => {
    queries.push(method)
    assert.equal(params.operationId, entry.operationId)
    return { version: 1, operationId: entry.operationId, target: entry.target, method: entry.method, requestDigest: 'a'.repeat(64), state: 'completed', acceptedAt: '', updatedAt: '', result: { kind: 'rule', resourceId, etag: '"1"' } } satisfies OperationRecord
  })
  await tick(); await tick()
  await next.operations.refresh()
  assert.equal(writes, 1)
  assert.ok(queries.length > 0 && queries.every(method => method === '_monkeyai/operations/get'))
  assert.equal(next.operations.getSnapshot().entries[0].state, 'completed')
})

test('credential-bearing connectors are rejected before local persistence or network submission', async t => {
  const f = fixture(t)
  let calls = 0
  const connection = f.operations.attach(target, support, async () => { calls++; return {} })
  await assert.rejects(f.operations.execute(connection, '_monkeyai/resources/save', { kind: 'connector', input: { oauth_client_secret: 'secret' } }), /resource_writes_unavailable/)
  assert.equal(f.storage.entries.size, 0)
  assert.equal(calls, 0)
})

test('a receipt for another resource cannot confirm the requested update and the transport never retries', async t => {
  const f = fixture(t), id = randomUUID()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ target: { serverId: target.serverId, userId: target.userId, machineId: target.machineId }, result: { kind: 'rule', resourceId: randomUUID(), etag: '"2"' } }) })
  await assert.rejects(f.writer.submit(f.agent, '_monkeyai/resources/save', { kind: 'rule', id, etag: '"1"', input: { content: 'new' }, _meta: { operationId: randomUUID() } }), /invalid_operation_response/)
  assert.equal(calls, 1)
})

test('a pending rule receipt survives recovery without a published revision or a second submission', async t => {
  const f = fixture(t), resourceId = randomUUID(), approval_id = randomUUID()
  const pending = { kind: 'rule', resourceId, approval_id }
  let writes = 0
  const connection = f.operations.attach(target, support, async () => { writes++; return pending })
  const value = await f.operations.execute(connection, '_monkeyai/resources/save', { kind: 'rule', id: resourceId, etag: '"7"', input: { content: 'draft' } })
  assert.deepEqual(value, pending)
  assert.equal(writes, 1)
  assert.equal([...f.storage.entries.values()][0].state, 'completed')
  assert.deepEqual([...f.storage.entries.values()][0].result, pending)
})
