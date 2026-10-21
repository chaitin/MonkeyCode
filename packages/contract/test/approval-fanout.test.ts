/**
 * [INPUT]: 依赖真实 runtime、ACP 客户端与审批和提问引擎场景。
 * [OUTPUT]: 验证多控制端投递、首答、落选关闭、断线后继续等待，以及停止时撤销请求并拒绝迟到回答。
 * [POS]: 多端审批黑盒回归；引擎回答计数验证没有重复副作用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, newSession, prompt, scenario } from '../src/harness.ts'

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const allow = { outcome: { outcome: 'selected', optionId: 'allow' } }

for (const kind of ['permission', 'question'] as const) {
  test(`stopping during a pending ${kind} cancels its record and delivery without accepting a late answer`, { timeout: 30_000 }, async t => {
    const { rt } = await scenario(t)
    const wire = await client(rt)
    const sessionId = await newSession(wire, rt)
    await wire.request('session/set_mode', { sessionId, modeId: 'default' })
    const method = kind === 'permission' ? 'session/request_permission' : '_monkeyai/session/question'
    const held = deferred<unknown>()
    wire.handle(method, () => held.promise)
    const running = prompt(wire, sessionId, kind === 'permission' ? 'tool:Bash:must not run' : 'question:选择|要哪一个？|甲,乙')
    await wire.until(() => wire.requests(method).length === 1, `${kind} received`)

    wire.notify('session/cancel', { sessionId })
    assert.equal((await running).stopReason, 'cancelled')
    await wire.until(() => wire.notifications('_monkeyai/session/request_cancelled').some(value => value.sessionId === sessionId && value.reason === 'cancelled'), `${kind} withdrawn`)
    const directory = join(rt.profileDir, 'runtime', 'interactions', sessionId)
    const records = readdirSync(directory).map(name => JSON.parse(readFileSync(join(directory, name), 'utf8')) as { kind: string; state: string })
    assert.deepEqual(records.map(record => ({ kind: record.kind, state: record.state })), [{ kind, state: 'cancelled' }])

    held.resolve(kind === 'permission' ? allow : { answers: [{ header: '选择', question: '要哪一个？', selected: ['甲'] }] })
    await wire.request('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
    assert.equal((await prompt(wire, sessionId, 'echo:continue after stopping')).stopReason, 'end_turn')
    assert.equal(wire.requests(method).length, 1, 'the cancelled request must not reappear after reopening')
    assert.equal(rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === `${kind}/respond`).length, 0, 'a late selection must not reach the engine')
  })
}

test('two session observers receive the same approval; the first answer closes the other prompt', { timeout: 30_000 }, async t => {
  const { rt } = await scenario(t)
  const first = await client(rt), second = await client(rt)
  const sessionId = await newSession(first, rt)
  await first.request('session/set_mode', { sessionId, modeId: 'default' })
  await second.request('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
  const a = deferred<unknown>(), b = deferred<unknown>()
  first.handle('session/request_permission', () => a.promise)
  second.handle('session/request_permission', () => b.promise)
  const running = prompt(first, sessionId, 'tool:Bash:approved once')
  const received = (wire: typeof first) => wire.frames.some(frame => frame.direction === 'in' && frame.message.method === 'session/request_permission')
  // until 只在自己这条连接收到帧时检查：两个观察者各等各的，否则后到的那个不会唤醒前者的等待
  await Promise.all([
    first.until(() => received(first), 'original observer received approval'),
    second.until(() => received(second), 'second observer received approval'),
  ])
  a.resolve(allow)
  await running
  await second.until(() => second.notifications('_monkeyai/session/request_cancelled').some(value => value.reason === 'answered_elsewhere'), 'losing prompt closed')
  b.resolve({ outcome: { outcome: 'selected', optionId: 'reject' } })
  await second.request('session/list', {})
  const answers = rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'permission/respond')
  assert.equal(answers.length, 1)
  assert.equal((answers[0].message.params as { approved: boolean }).approved, true)
})

test('an observer joining after the original disconnect can answer the retained request', { timeout: 30_000 }, async t => {
  const { rt } = await scenario(t)
  const first = await client(rt)
  const sessionId = await newSession(first, rt)
  await first.request('session/set_mode', { sessionId, modeId: 'default' })
  const held = deferred<unknown>()
  first.handle('session/request_permission', () => held.promise)
  const running = prompt(first, sessionId, 'tool:Bash:after reconnect').catch(() => undefined)
  await first.until(() => first.frames.some(frame => frame.direction === 'in' && frame.message.method === 'session/request_permission'), 'approval received')
  await first.close()
  await running
  assert.equal(rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'permission/respond').length, 0)
  const second = await client(rt)
  second.handle('session/request_permission', () => allow)
  await second.request('session/load', { sessionId, cwd: rt.workspace, mcpServers: [] })
  await second.until(() => rt.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'permission/respond'), 'reconnected answer reached engine')
  held.resolve({ outcome: { outcome: 'cancelled' }, _meta: { abandoned: true } })
  const answers = rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'permission/respond')
  assert.equal(answers.length, 1)
  assert.equal((answers[0].message.params as { approved: boolean }).approved, true)
})
