/**
 * [INPUT]: 依赖真实 runtime、ACP 客户端与工具审批引擎场景。
 * [OUTPUT]: 验证多控制端投递、首答、落选关闭与断线后继续等待。
 * [POS]: 多端审批黑盒回归；引擎回答计数验证没有重复副作用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { client, newSession, prompt, scenario } from '../src/harness.ts'

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const allow = { outcome: { outcome: 'selected', optionId: 'allow' } }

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
