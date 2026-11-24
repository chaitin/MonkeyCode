/**
 * [INPUT]: 依赖真实会话 store、固定窗口目标和可控重连定时器。
 * [OUTPUT]: 验证重连退避、本机中断投影及远程断线保留执行状态。
 * [POS]: 会话连接生命周期回归，远程任务结束必须来自执行端状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as errors from '../src/shared/errors.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const { create } = require('zustand')
const { methods } = require('@agentclientprotocol/sdk')
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

// 截获 store 排的重连定时器，其余定时器照常
function fakeTimers(t: any) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const pending = new Map<number, { callback: () => void; delay: number }>()
  let id = 10_000
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) => {
    if (typeof delay === 'number' && delay >= 1500) {
      pending.set(++id, { callback, delay })
      return id
    }
    return real.setTimeout(callback, delay, ...args)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((key: unknown) => {
    if (typeof key === 'number' && pending.delete(key)) return
    real.clearTimeout(key as any)
  }) as typeof clearTimeout
  t.after(() => Object.assign(globalThis, real))
  return {
    pending,
    delays: () => [...pending.values()].map((entry) => entry.delay),
    fire: async () => {
      const entries = [...pending.values()]
      pending.clear()
      entries.forEach((entry) => entry.callback())
      await settle()
    },
  }
}

function fixture(remote = false) {
  let handlers: any
  let connectAttempt: () => Promise<unknown> = async () => ({})
  const agent = { request: async (method: string) => (method === methods.agent.session.list ? { sessions: [] } : {}) }
  const acp = {
    connect: async () => { await connectAttempt(); return agent },
    disconnect: () => {},
    methods,
    setHandlers: (value: any) => { handlers = value },
  }
  // 画布 store 经 @/services/host 在加载时就去摸 window，这里没有 DOM，给个空宿主
  const loader = createSourceLoader({ zustand: { create }, '@/services/acp': acp, '@/shared/errors': errors, '@/services/host': { host: {}, windowTarget: () => remote ? { transport: 'relay' } : null } })
  const module = loader.load(loader.source('features/sessions/store.ts'))
  return {
    store: module.useSessions,
    emptyView: loader.load(loader.source('features/sessions/transcript.ts')).emptyView,
    reconnectDelay: module.reconnectDelay as (failures: number) => number,
    handlers: () => handlers,
    failWith: (message: string | null) => { connectAttempt = message === null ? async () => ({}) : async () => { throw new Error(message) } },
  }
}

test('reconnect delays double from 1.5s and cap at 30s', () => {
  const f = fixture()
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(f.reconnectDelay), [1500, 3000, 6000, 12000, 24000, 30000, 30000])
})

test('a lost connection retries with increasing delays until it succeeds, then starts over', async (t) => {
  const timers = fakeTimers(t)
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().init()
  assert.equal(f.store.getState().ready, true)

  f.failWith('runtime exited')
  const before = Date.now()
  f.handlers().onDisconnect()
  assert.equal(f.store.getState().ready, false)
  assert.deepEqual(timers.delays(), [1500])
  assert.ok(f.store.getState().reconnectAt! >= before + 1500)

  for (const delay of [3000, 6000, 12000, 24000, 30000, 30000]) {
    await timers.fire()
    assert.equal(f.store.getState().ready, false)
    assert.equal(f.store.getState().connectError, 'runtime exited')
    assert.deepEqual(timers.delays(), [delay], 'each failure waits longer, capped at 30s')
  }

  f.failWith(null)
  await timers.fire()
  assert.equal(f.store.getState().ready, true)
  assert.equal(f.store.getState().connectError, null)
  assert.equal(f.store.getState().reconnectAt, null)
  assert.equal(timers.pending.size, 0)

  // 重新连上后再断，退避从头开始
  f.failWith('runtime exited')
  f.handlers().onDisconnect()
  assert.deepEqual(timers.delays(), [1500])
})

test('manual retry resets the backoff and reset() cancels pending reconnects', async (t) => {
  const timers = fakeTimers(t)
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.failWith('runtime exited')
  await f.store.getState().init()
  await timers.fire()
  await timers.fire()
  assert.deepEqual(timers.delays(), [12000])

  await f.store.getState().retryConnect()
  assert.equal(f.store.getState().ready, false)
  assert.deepEqual(timers.delays(), [3000], 'a manual retry starts the sequence over')

  f.store.getState().reset()
  assert.equal(timers.pending.size, 0)
  assert.equal(f.store.getState().reconnectAt, null)
})

test('a runtime that keeps crashing is reported as runtime_failed and still retried', async (t) => {
  const timers = fakeTimers(t)
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.failWith("Error invoking remote method 'runtime:endpoint': Error: runtime_failed")
  await f.store.getState().init()
  assert.equal(f.store.getState().connectError, 'runtime_failed', 'the IPC prefix is stripped so the banner can recognise the code')
  assert.deepEqual(timers.delays(), [3000])
  f.failWith(null)
  await timers.fire()
  assert.equal(f.store.getState().ready, true)
  assert.equal(f.store.getState().connectError, null)
})

for (const remote of [false, true]) test(`${remote ? 'remote' : 'local'} disconnection projects execution state correctly`, async t => {
  fakeTimers(t)
  const f = fixture(remote)
  t.after(() => f.store.getState().reset())
  await f.store.getState().init()
  f.store.setState({
    sessions: [{ id: 's', cwd: '/workspace', title: 'Task', updatedAt: '', status: 'running' }, { id: 'background', cwd: '/workspace', title: 'Background', updatedAt: '', status: 'idle', processesRunning: true }],
    views: { s: f.emptyView('s', '/workspace') },
  })
  const task = { id: 'a', type: 'agent', status: 'running', subject: 'Research', background: true, toolCallId: 'call-1', startedAt: 1 }
  f.handlers().onSessionState({ sessionId: 's', state: { status: 'running', tasks: [task], executionId: 'execution-1' }, eventSeq: 1, finish: false })
  f.handlers().onDisconnect()
  const disconnected = f.store.getState()
  assert.equal(disconnected.ready, false)
  assert.equal(disconnected.views.s.status, remote ? 'running' : 'interrupted')
  assert.equal(disconnected.sessions[0].status, remote ? 'running' : 'interrupted')
  assert.equal(disconnected.sessions[0].agentsRunning, remote)
  assert.equal(disconnected.sessions[1].processesRunning, remote)
  assert.equal(disconnected.views.s.tasks[0].status, remote ? 'running' : 'stopped')
  assert.equal(disconnected.attention.s?.kind, remote ? undefined : 'interrupted')
  assert.deepEqual(disconnected.notifications, [])
  if (remote) {
    await f.store.getState().retryConnect()
    f.handlers().onSessionState({ sessionId: 's', state: { status: 'idle', tasks: [{ ...task, status: 'completed' }] }, eventSeq: 2, finish: false })
    assert.equal(f.store.getState().ready, true)
    assert.equal(f.store.getState().views.s.status, 'idle')
    assert.equal(f.store.getState().views.s.tasks[0].status, 'completed')
  }
})
