/**
 * [INPUT]: 依赖真实票据缓存、可控计时与宿主请求替身。
 * [OUTPUT]: 验证握手失败重验、迟到失败隔离、并发续期、关窗复用和账号边界。
 * [POS]: main 远程凭据生命周期回归，不依赖 Electron 进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DeviceConnections } from '../src/main/device-connections.ts'
import { runtimeAcpTarget } from '@monkeyai/protocol'

const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
const cid = '10000000-0000-4000-8000-000000000004'
const ticket = (version = 1) => ({ connectionId: cid, machineId: target.machineId, httpBase: `https://control.test/api/v1/endpoints/${target.machineId}/proxy/`, token: String(version).repeat(43), version, remainingMs: 1000, scopes: ['session:read'] })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('concurrent readers share one request and clear rejects its late reply', async t => {
  let calls = 0, resolve
  const connections = new DeviceConnections(async () => { calls++; return new Promise(done => { resolve = done }) })
  t.after(() => connections.clear())
  const one = connections.get(target), two = connections.get(target)
  assert.equal(one, two); assert.equal(calls, 1)
  connections.clear()
  const first = assert.rejects(one, /device_target_changed/)
  const second = assert.rejects(two, /device_target_changed/)
  resolve(ticket())
  await Promise.all([first, second])
})

test('ticket rotation keeps the connection and expired tickets are never returned', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0, version = 0
  const requested = []
  const connections = new DeviceConnections(async (_target, previous) => { requested.push(previous); return ticket(++version) }, () => now)
  t.after(() => connections.clear())
  const first = await connections.get(target)
  now = 800; t.mock.timers.tick(800); await tick()
  const next = await connections.get(target)
  assert.deepEqual(requested, [undefined, cid]); assert.notEqual(first.token, next.token); assert.equal(first.connectionId, next.connectionId)
  now = 2000
  await connections.get(target)
  assert.equal(requested.at(-1), undefined, 'an expired logical connection cannot be renewed')
})

test('a delayed or retargeted ticket cannot be adopted', async t => {
  let now = 0
  const delayed = new DeviceConnections(async () => { now = 1001; return ticket() }, () => now)
  t.after(() => delayed.clear())
  await assert.rejects(delayed.get(target), /invalid_device_ticket/)
  const wrong = new DeviceConnections(async () => ({ ...ticket(), machineId: target.serverId }))
  t.after(() => wrong.clear())
  await assert.rejects(wrong.get(target), /invalid_device_ticket/)
})

for (const scheme of ['http', 'https']) test(`${scheme} tickets keep ACP and files on the configured protocol`, async t => {
  const current = { ...ticket(), httpBase: ticket().httpBase.replace('https:', scheme + ':'), filesOrigin: `${scheme}://files.test` }
  const valid = new DeviceConnections(async () => current)
  t.after(() => valid.clear())
  const endpoint = await valid.get(target)
  assert.equal(endpoint.filesOrigin, current.filesOrigin)
  assert.equal(endpoint.httpBase, current.httpBase)
  assert.equal(runtimeAcpTarget(endpoint).url, current.httpBase.replace('http', 'ws') + 'acp')
  const otherScheme = scheme === 'https' ? 'http' : 'https'
  for (const filesOrigin of [`${otherScheme}://files.test`, `${scheme}://user:pass@files.test`, `${scheme}://files.test/path`, `${scheme}://files.test/?token=secret`]) {
    const invalid = new DeviceConnections(async () => ({ ...current, filesOrigin }))
    t.after(() => invalid.clear())
    await assert.rejects(invalid.get(target), /invalid_device_ticket/)
  }
})

test('remote tickets reject non-HTTP protocols', async t => {
  for (const scheme of ['ftp', 'file', 'ws', 'wss']) {
    const invalid = new DeviceConnections(async () => ({ ...ticket(), httpBase: ticket().httpBase.replace('https:', scheme + ':') }))
    t.after(() => invalid.clear())
    await assert.rejects(invalid.get(target), /invalid_device_ticket/)
  }
})

test('reopening the same target does not consume another connection slot', async t => {
  let created = 0, version = 0
  const connections = new DeviceConnections(async (_target, previous) => { if (!previous) created++; return ticket(++version) })
  t.after(() => connections.clear())
  for (let window = 0; window < 20; window++) {
    assert.equal((await connections.get(target)).connectionId, cid)
    connections.release(target)
  }
  assert.equal(created, 1)
  assert.equal(version, 20, 'each reopening revalidates the existing logical connection')
})

test('closed windows stop renewing, discard expired tickets, and resume renewal when reopened', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0, version = 0
  const requested = []
  const connections = new DeviceConnections(async (_target, previous) => { requested.push(previous); return ticket(++version) }, () => now)
  t.after(() => connections.clear())
  await connections.get(target)
  connections.release(target)
  now = 800; t.mock.timers.tick(800); await tick()
  assert.deepEqual(requested, [undefined], 'idle windows must not renew')
  await connections.get(target)
  now = 801; t.mock.timers.tick(1); await tick()
  assert.deepEqual(requested, [undefined, cid], 'reopened windows resume renewal on the original connection')
  connections.release(target)
  now = 2000; t.mock.timers.tick(1199); await tick()
  assert.equal(requested.length, 2, 'an idle ticket expires without renewal')
  await connections.get(target)
  assert.deepEqual(requested, [undefined, cid, undefined])
})

test('closing while the first ticket is pending retains that allocation for reopening', async t => {
  let calls = 0, resolve
  const connections = new DeviceConnections(async () => { calls++; return new Promise(done => { resolve = done }) })
  t.after(() => connections.clear())
  const pending = connections.get(target)
  connections.release(target)
  const reopened = connections.get(target)
  assert.equal(pending, reopened)
  resolve(ticket())
  await reopened
  assert.equal(calls, 1)
})

test('a renewal finishing after window closure does not restart background renewal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0, calls = 0, resolve
  const connections = new DeviceConnections(async () => ++calls === 2 ? new Promise(done => { resolve = done }) : ticket(calls), () => now)
  t.after(() => connections.clear())
  await connections.get(target)
  now = 800; t.mock.timers.tick(800); await tick()
  assert.equal(calls, 2)
  connections.release(target)
  resolve(ticket(2)); await tick()
  now = 1600; t.mock.timers.tick(800); await tick()
  assert.equal(calls, 2, 'the late reply cannot reactivate a closed window')
  assert.equal((await connections.get(target)).token, ticket(3).token)
})

test('account invalidation clears idle tickets as well as active tickets', async t => {
  let calls = 0
  const connections = new DeviceConnections(async () => { calls++; return ticket() })
  t.after(() => connections.clear())
  await connections.get(target)
  connections.release(target)
  connections.clear()
  await connections.get(target)
  assert.equal(calls, 2)
})

test('a target restored while the window is closed cannot leave an invalid connection cached', async t => {
  const requested = []
  const expired = Object.assign(new Error('Invalid request'), { data: { reason: 'connection_expired' } })
  const connections = new DeviceConnections(async (_target, previous) => {
    requested.push(previous)
    if (previous) throw expired
    return ticket()
  })
  t.after(() => connections.clear())
  await connections.get(target)
  connections.release(target)
  await assert.rejects(connections.get(target), error => error === expired)
  await connections.get(target)
  assert.deepEqual(requested, [undefined, cid, undefined])
})


test('a rejected ticket revalidates its connection, joins concurrent refreshes and ignores stale failures', async t => {
  let calls = 0, complete
  const connections = new DeviceConnections(async (_target, previous) => {
    calls++
    if (calls === 1) return ticket(1)
    assert.equal(previous, cid)
    return new Promise(resolve => { complete = resolve })
  })
  t.after(() => connections.clear())
  const first = await connections.get(target)
  const refreshed = connections.get(target, first.token)
  assert.equal(connections.get(target, first.token), refreshed)
  assert.equal(connections.get(target), refreshed)
  complete(ticket(2))
  assert.equal((await refreshed).token, ticket(2).token)
  assert.equal((await connections.get(target, first.token)).token, ticket(2).token)
  assert.equal(calls, 2, 'a late failure of an old token does not invalidate its replacement')
})

test('an active revoked connection is dropped after revalidation and the next attempt can allocate anew', async t => {
  const requested = []
  const connections = new DeviceConnections(async (_target, previous) => {
    requested.push(previous)
    if (previous) throw Object.assign(new Error('Invalid request'), { data: { reason: 'connection_expired' } })
    return ticket(requested.length)
  })
  t.after(() => connections.clear())
  const first = await connections.get(target)
  await assert.rejects(connections.get(target, first.token), /Invalid request/)
  assert.notEqual((await connections.get(target)).token, first.token)
  assert.deepEqual(requested, [undefined, cid, undefined])
})

test('a transient refresh failure never allocates another logical connection', async t => {
  let calls = 0
  const connections = new DeviceConnections(async (_target, previous) => {
    calls++
    if (calls === 1) return ticket()
    assert.equal(previous, cid)
    throw new Error('network unavailable')
  })
  t.after(() => connections.clear())
  const first = await connections.get(target)
  await assert.rejects(connections.get(target, first.token), /network unavailable/)
  assert.equal((await connections.get(target)).connectionId, first.connectionId)
  assert.equal(calls, 2)
})
