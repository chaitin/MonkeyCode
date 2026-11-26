/**
 * [INPUT]: 依赖真实云电脑客户端、协议状态函数、可控账号请求与持久记录替身。
 * [OUTPUT]: 验证镜像选择与幂等键绑定、跨版本原请求恢复与显式另建、旧接口兼容、跨页身份索引完整性、同键合并、账号隔离和生命周期判断。
 * [POS]: 云电脑控制面恢复回归；不访问真实账号或创建云资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { environmentHourlyEstimate, environmentState, isEnvironmentName, type CloudEnvironment, type EnvironmentResult, type EnvironmentReceipt } from '../../../packages/protocol/src/environments.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import type { EnvironmentClient, PendingEnvironmentChange } from '../src/services/environments/index.ts'

const scope = { serverUrl: 'https://server.test', userId: '10000000-0000-4000-8000-000000000001' }
const selection = { specification_id: '11111111-1111-4111-8111-111111111111', specification_version: 2, host_id: '22222222-2222-4222-8222-222222222222' }
const imageId = '33333333-3333-4333-8333-333333333333'
const environment: CloudEnvironment = {
  id: '10000000-0000-4000-8000-000000000002', user_id: scope.userId, name: '项目 A', machine_id: '10000000-0000-4000-8000-000000000003',
  generation: 3, observed_generation: 3, desired: 'running', phase: 'running', stale: false, runtime_ready: true, connectable: true,
  storage_retained: true, workload_verified: false, reason: '', spec: { resource: { cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 } },
}
const receipt: EnvironmentResult<EnvironmentReceipt> = { data: { environment, operation: { id: 'op', environment_id: environment.id, generation: 1, desired: 'running', status: 'succeeded', reason: '', created_at: '2026-11-05T00:00:00Z', finished_at: null } } }
function fixture() {
  const rows = new Map<string, PendingEnvironmentChange>()
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let failStorage = false
  let respond: () => Promise<unknown> = async () => receipt
  const loader = createSourceLoader({
    '@/services/account': { requestAccount: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params: structuredClone(params) })
      if (method.endsWith('/change')) assert.ok([...rows.values()].some(row => row.mutation.request_key === params.request_key && row.attempted), 'must commit before sending')
      return respond()
    } },
    '@/services/acp/record-database': { RecordDatabase: class {
      async findOrPut(record: PendingEnvironmentChange, matches: (row: unknown) => boolean, fallback?: (row: unknown) => boolean) {
        if (failStorage) throw new Error('disk full')
        const candidates = [...rows.values()]
        const existing = candidates.find(matches) ?? (fallback && candidates.find(fallback))
        if (existing) return structuredClone(existing)
        rows.set(record.key, structuredClone(record))
        return record
      }
      async put(record: PendingEnvironmentChange) { if (failStorage) throw new Error('disk full'); rows.set(record.key, structuredClone(record)) }
      async remove(key: string) { if (failStorage) throw new Error('disk full'); rows.delete(key) }
    } },
  })
  const factory = loader.load(loader.source('services/environments/index.ts')).environmentClient as (owner: typeof scope) => EnvironmentClient
  return { rows, calls, client: factory(scope), factory, respond: (fn: typeof respond) => { respond = fn }, failStorage: (value = true) => { failStorage = value } }
}

test('unknown creation survives reopening and recovery uses the exact key and name', async t => {
  for (const code of ['response_lost', 'invalid_environment_response']) await t.test(code, async () => {
    const f = fixture()
    const record = await f.client.prepare({ action: 'create', ...selection, image_id: imageId, name: '项目 A' })
    assert.equal(f.calls.length, 0)
    f.respond(async () => {
      if (code === 'response_lost') throw new Error('response lost')
      return { data: null, error: { code, uncertain: true } }
    })
    const result = await f.client.send(record)
    assert.equal(result.error?.uncertain, true)
    const reopened = f.factory(scope)
    const saved = await reopened.prepare({ action: 'create', ...selection, image_id: imageId, name: '项目 A' })
    assert.deepEqual(saved.mutation, record.mutation)
    f.respond(async () => receipt)
    assert.deepEqual(await reopened.send(saved), receipt)
    assert.deepEqual(f.calls[0], f.calls[1])
    assert.equal(f.rows.size, 0)
  })
})

test('recovery preserves the original request when authorization or the outcome remains uncertain', async () => {
  const f = fixture()
  const record = await f.client.prepare({ action: 'stop', id: environment.id, generation: 3 })
  f.respond(async () => { throw new Error('timeout') })
  await f.client.send(record)
  for (const error of [
    { code: 'permission_denied', uncertain: false },
    { code: 'auth_required', uncertain: false },
    { code: 'idempotency_conflict', uncertain: false },
    { code: 'generation_conflict', uncertain: true },
  ]) {
    f.respond(async () => ({ data: null, error }))
    assert.equal((await f.client.send(record)).error?.uncertain, true, error.code)
    assert.equal(f.rows.size, 1)
    assert.deepEqual(f.calls[0].params, f.calls.at(-1)!.params)
  }
})

test('a definitive generation conflict during recovery retires the old request for a new decision', async () => {
  for (const action of ['start', 'stop', 'delete'] as const) {
    const f = fixture()
    const record = await f.client.prepare({ action, id: environment.id, generation: 3 })
    f.respond(async () => { throw new Error('response lost') })
    await f.client.send(record)
    const reopened = f.factory(scope)
    const saved = await reopened.prepare({ action, id: environment.id, generation: 3 })
    const conflict = { data: null, error: { code: 'generation_conflict', uncertain: false } }
    f.respond(async () => conflict)
    assert.deepEqual(await reopened.send(saved), conflict, action)
    assert.deepEqual(f.calls[0].params, f.calls[1].params)
    assert.equal(f.rows.size, 0)
    const next = await reopened.prepare({ action, id: environment.id, generation: 4 })
    assert.notEqual(next.mutation.request_key, record.mutation.request_key)
    f.respond(async () => receipt)
    await reopened.send(next)
    assert.equal(f.calls.at(-1)!.params.generation, 4)
  }
})

for (const [outcome, result] of Object.entries({
  rejected: { data: null, error: { code: 'quota_exceeded', uncertain: false } },
  unknown: { data: null, error: { code: 'unavailable', uncertain: true } },
  accepted: receipt,
})) {
  test(`reopening shares the active request when its outcome is ${outcome}`, async () => {
    const f = fixture()
    const record = await f.client.prepare({ action: 'create', ...selection, name: '项目 A' })
    const replies: ((value: typeof result) => void)[] = []
    f.respond(() => new Promise(resolve => { replies.push(resolve) }))
    const first = f.client.send(record)
    const reopened = f.factory(scope)
    const saved = await reopened.prepare({ action: 'create', ...selection, name: '项目 A' })
    const recovery = reopened.send(saved)
    await new Promise(resolve => setImmediate(resolve))
    const requests = f.calls.length
    for (const reply of replies) reply(result)
    assert.deepEqual(await Promise.all([first, recovery]), [result, result])
    assert.equal(requests, 1, 'the remounted view must share the in-flight request')
    const remaining = [...f.rows.values()]
    if (result.error?.uncertain) {
      assert.equal(remaining.length, 1)
      assert.deepEqual(remaining[0].mutation, record.mutation)
      f.respond(async () => receipt)
      await reopened.send(remaining[0])
      assert.deepEqual(f.calls[0].params, f.calls[1].params)
    }
    assert.equal(f.rows.size, 0)
  })
}

test('a failed storage commit releases the in-flight request without sending', async () => {
  const f = fixture()
  const record = await f.client.prepare({ action: 'create', ...selection, name: '项目 A' })
  f.failStorage()
  await assert.rejects(f.client.send(record), /disk full/)
  assert.equal(f.calls.length, 0)
  f.failStorage(false)
  assert.deepEqual(await f.client.send(record), receipt)
  assert.equal(f.calls.length, 1)
  assert.equal(f.rows.size, 0)
})

test('a definitive initial conflict permits a new user decision; storage failure never sends', async () => {
  const f = fixture()
  const record = await f.client.prepare({ action: 'delete', id: environment.id, generation: 3 })
  f.respond(async () => ({ data: null, error: { code: 'generation_conflict', uncertain: false } }))
  assert.equal((await f.client.send(record)).error?.uncertain, false)
  assert.equal(f.rows.size, 0)
  f.failStorage()
  await assert.rejects(f.client.prepare({ action: 'create', ...selection, name: 'another' }))
  await assert.rejects(f.client.send(record))
  assert.equal(f.calls.length, 1)
})

test('recovery is isolated by both user and server; corrupted records block new writes', async () => {
  const f = fixture()
  const record = await f.client.prepare({ action: 'create', ...selection, name: '项目 A' })
  for (const other of [{ ...scope, userId: 'other' }, { ...scope, serverUrl: 'https://other.test' }]) {
    const client = f.factory(other)
    const own = await client.prepare({ action: 'create', ...selection, name: '项目 A' })
    assert.notEqual(own.mutation.request_key, record.mutation.request_key)
    await assert.rejects(client.send(record), /account_changed/)
  }
  assert.equal(f.calls.length, 0)
  f.rows.set(record.key, { ...record, mutation: { action: 'create', name: 'invalid', request_key: 'different-key' } })
  await assert.rejects(f.client.prepare({ action: 'create', ...selection, name: 'invalid' }), /environment_storage_unavailable/)
})

test('only identical submissions share a saved key; starting an existing namesake is independent', async () => {
  const f = fixture()
  const input = { action: 'create' as const, ...selection, name: '1111' }
  const [first, retry] = await Promise.all([f.client.prepare(input), f.factory(scope).prepare(input)])
  assert.equal(retry.key, first.key)
  for (const changed of [{ ...input, name: '2222' }, { ...input, specification_version: 3 }, { ...input, host_id: undefined }, { ...input, image_id: imageId }]) {
    assert.notEqual((await f.client.prepare(changed)).key, first.key)
  }
  const start = await f.client.prepare({ action: 'start', id: environment.id, generation: 3 })
  assert.deepEqual(await f.client.send(start), receipt)
  assert.equal(f.rows.has(first.key), true)
})

test('lifecycle shows the requested operation until its generation is confirmed', () => {
  assert.equal(environmentState({ ...environment, phase: 'pending', observed_generation: 0 }), 'starting')
  assert.equal(environmentState({ ...environment, generation: 4 }), 'starting')
  assert.equal(environmentState({ ...environment, desired: 'stopped', generation: 4 }), 'stopping')
  assert.equal(environmentState({ ...environment, desired: 'deleted', generation: 4 }), 'deleting')
  assert.equal(environmentState({ ...environment, desired: 'stopped', phase: 'stopped', stale: true }), 'stopped')
  assert.equal(environmentState({ ...environment, desired: 'deleted', phase: 'failed' }), 'failed')
})

test('environment names use the device alias byte limit', () => {
  assert.equal(isEnvironmentName('中'.repeat(42) + 'ab'), true)
  for (const name of ['中'.repeat(43), '', ' name ', 'a\n', 'a\u0085b']) assert.equal(isEnvironmentName(name), false)
})

test('device identity discovery scans all pages and includes deleted computers', async () => {
  const f = fixture()
  f.respond(async () => {
    const { page, page_size } = f.calls.at(-1)!.params
    assert.equal(page_size, 100)
    return { data: { items: page === 1 ? Array.from({ length: 100 }, () => environment) : [
      { ...environment, machine_id: 'deleted-machine', desired: 'deleted', phase: 'deleted' },
      { ...environment, machine_id: null },
    ], page, page_size } }
  })
  assert.deepEqual(await f.client.machineIds(new AbortController().signal, f.client.list(1, 100)), { data: [environment.machine_id, 'deleted-machine'] })
  assert.deepEqual(f.calls.map(call => call.params.page), [1, 2])
  assert.ok(f.calls.every(call => call.params.serverUrl === scope.serverUrl && call.params.userId === scope.userId))
})

test('device identity discovery rejects partial indexes and stops after cancellation', async () => {
  const f = fixture()
  const controller = new AbortController()
  for (const code of ['unavailable', 'unsupported']) {
    f.respond(async () => f.calls.at(-1)!.params.page === 1 ? { data: { items: [environment], page: 1, page_size: 1 } }
      : { data: null, error: { code, uncertain: false } })
    assert.deepEqual(await f.client.machineIds(controller.signal, f.client.list(1, 1)), { data: null, error: { code: 'unavailable', uncertain: false } })
  }
  f.respond(async () => {
    controller.abort()
    return { data: { items: Array.from({ length: 100 }, () => environment), page: 1, page_size: 100 } }
  })
  const before = f.calls.length
  await assert.rejects(f.client.machineIds(controller.signal, f.client.list(1, 100)), /aborted/)
  assert.equal(f.calls.length, before + 1)
})

test('legacy name-only creation replays exactly and a definitive missing-spec rejection unlocks it', async () => {
  const f = fixture()
  const mutation = { action: 'create' as const, name: '旧请求', request_key: 'legacy-key' }
  const key = JSON.stringify([JSON.stringify(scope), mutation.request_key])
  f.rows.set(key, { key, scope, mutation, attempted: true })
  const record = await f.client.prepare({ action: 'create', ...selection, name: '旧请求' })
  f.respond(async () => ({ data: null, error: { code: 'invalid_request', uncertain: false } }))
  assert.equal((await f.client.send(record)).error?.uncertain, false)
  assert.deepEqual(f.calls[0].params, { ...scope, ...mutation })
  assert.equal(f.rows.size, 0)
})

test('after an upgrade the old accepted request replays without image_id before a second key can be stored', async () => {
  const f = fixture()
  const input = { action: 'create' as const, name: '跨版本', ...selection }
  const old = await f.client.prepare(input)
  f.respond(async () => { throw new Error('receipt lost after acceptance') })
  await f.client.send(old)
  const upgraded = f.factory(scope)
  const withImage = { ...input, image_id: imageId }
  const candidate = await upgraded.prepare(withImage)
  assert.deepEqual(candidate.mutation, old.mutation)
  assert.equal(f.rows.size, 1)
  assert.equal(f.calls.length, 1)
  f.respond(async () => receipt)
  assert.deepEqual(await upgraded.send(candidate), receipt)
  assert.deepEqual(f.calls[1], f.calls[0])
  assert.equal(f.rows.size, 0)
})

test('an explicitly separate image request keeps its own key and takes priority on retry', async () => {
  const f = fixture()
  const input = { action: 'create' as const, name: '并存', ...selection }
  const original = await f.client.prepare(input)
  f.respond(async () => { throw new Error('receipt lost') })
  await f.client.send(original)
  const withImage = { ...input, image_id: imageId }
  const separate = await f.client.prepare(withImage, true)
  assert.notEqual(separate.key, original.key)
  assert.equal((await f.client.prepare(withImage)).key, separate.key)
  assert.equal(f.rows.size, 2)
})

test('replay releases the creation key after a definitive scheduling or billing refusal', async () => {
  for (const code of ['specification_changed', 'specification_unavailable', 'image_unavailable', 'image_architecture_mismatch', 'configuration_unavailable', 'insufficient_credits', 'host_access_denied']) {
    const f = fixture()
    const record = await f.client.prepare({ action: 'create', name: 'A', ...selection })
    f.respond(async () => { throw new Error('timeout') })
    await f.client.send(record)
    f.respond(async () => ({ data: null, error: { code, uncertain: false } }))
    assert.equal((await f.client.send(record)).error?.uncertain, false)
    assert.deepEqual(f.calls[0], f.calls[1])
    assert.equal(f.rows.size, 0)
  }
})

test('an older runtime can still return details when its version query is missing', async () => {
  const f = fixture()
  f.respond(async () => { throw Object.assign(new Error('Method not found'), { code: -32601 }) })
  assert.deepEqual(await f.client.images(), { data: null })
  assert.deepEqual(f.calls.at(-1), { method: '_monkeyai/environments/images', params: scope })
  assert.deepEqual(await f.client.runtime(environment.id), { data: null, error: { code: 'unsupported', uncertain: false } })
  f.respond(async () => ({ data: environment }))
  assert.deepEqual(await f.client.get(environment.id), { data: environment })
})

test('hourly estimates combine fractional resources before rounding to a microcredit', () => {
  const spec = { id: selection.specification_id, version: 2, cpu_millis: 100, memory_bytes: 2 ** 29 }
  assert.equal(environmentHourlyEstimate(spec, { cpu_credits_per_core_hour: '0.000003', memory_credits_per_gib_hour: '0.000001' }), '0.000001')
  assert.equal(environmentHourlyEstimate(spec, { cpu_credits_per_core_hour: '0', memory_credits_per_gib_hour: '0' }), '0')
  assert.equal(environmentHourlyEstimate(spec, { enabled: false, cpu_credits_per_core_hour: '100', memory_credits_per_gib_hour: '50' }), null)
  assert.equal(environmentHourlyEstimate(spec, { enabled: true, cpu_credits_per_core_hour: '100', memory_credits_per_gib_hour: '50' }), '35')
})
