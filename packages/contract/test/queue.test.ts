/**
 * [INPUT]: 依赖真实 ACP、runtime 与可控引擎场景。
 * [OUTPUT]: 验证队列编辑、发送、补充指令、暂停与断线恢复。
 * [POS]: 队列调度的黑盒回归；同时断言界面快照与引擎输入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { StoredMessage, MessageQuote } from '@monkeyai/protocol'
import { join } from 'node:path'
import { client, newSession, prompt, scenario, turnStarted } from '../src/harness.ts'
import { launchRuntime, type RuntimeProcess, WEB_ORIGIN } from '../src/launch.ts'
import type { Wire } from '../src/wire.ts'

// Port the TS session-events queue regressions through the public ACP surface.
// Inspect engine requests as well as UI state: a plausible queue snapshot must
// not hide a duplicate send, an implicit steer, or a message sent after stop.
interface Queue {
  paused: boolean
  editingIds: string[]
  dispatchingId?: string
  submittingId?: string
  messages: { id: string; text: string; steer?: { state: string } }[]
}
const queue = async (page: Wire, sessionId: string, action = 'get', args: Record<string, unknown> = {}): Promise<Queue> =>
  (await page.request<{ queue: Queue }>('_monkeyai/session/queue', { sessionId, action, ...args })).queue
const requests = (rt: RuntimeProcess, method = 'session/sendMessage') => rt.engineLog()
  .filter(entry => entry.direction === 'in' && entry.message.method === method)
  .map(entry => entry.message.params as { message: string })
const sent = (rt: RuntimeProcess) => requests(rt).map(params => params.message)

async function waitQueue(page: Wire, id: string, check: (q: Queue) => boolean): Promise<Queue> {
  const deadline = Date.now() + 10_000
  let last: Queue
  do {
    last = await queue(page, id)
    if (!last.dispatchingId && !last.submittingId && check(last)) return last
    await new Promise(resolve => setTimeout(resolve, 10))
  } while (Date.now() < deadline)
  assert.fail(`queue did not settle: ${JSON.stringify(last)}`)
}

async function fixture(t: TestContext, ids = ['a', 'b', 'c'], env?: Record<string, string>) {
  const { rt } = await scenario(t, { env })
  const page = await client(rt)
  const id = await newSession(page, rt)
  const pending = prompt(page, id, 'hang')
  await turnStarted(page, id)
  for (const key of ids) await queue(page, id, 'add', { id: key, text: 'echo:' + key })
  return { rt, page, id, pending, async pause() {
    page.notify('session/cancel', { sessionId: id })
    assert.equal((await pending).stopReason, 'cancelled')
    return waitQueue(page, id, q => q.paused)
  } }
}

test('a paused queue supports idempotent add, edits, moves, removal and sending only the selected item', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  await f.pause()
  await queue(f.page, f.id, 'add', { id: 'a', text: 'duplicate must not replace a' })
  await queue(f.page, f.id, 'move', { id: 'c', beforeId: 'a' })
  await queue(f.page, f.id, 'update', { id: 'b', text: 'echo:edited B' })
  const before = await queue(f.page, f.id)
  assert.deepEqual(before.messages.map(m => [m.id, m.text]), [['c', 'echo:c'], ['a', 'echo:a'], ['b', 'echo:edited B']])
  await queue(f.page, f.id, 'remove', { id: 'a' })
  await queue(f.page, f.id, 'sendNow', { id: 'b' })
  const after = await waitQueue(f.page, f.id, q => q.messages.length === 1)
  assert.equal(after.paused, true)
  assert.deepEqual(after.messages.map(m => m.id), ['c'])
  assert.deepEqual(sent(f.rt), ['hang', 'echo:edited B'])
  await assert.rejects(queue(f.page, f.id, 'update', { id: 'b', text: 'too late' }))
  await assert.rejects(queue(f.page, f.id, 'move', { id: 'c', beforeId: 'b' }))
})

test('an editing item blocks later messages but lets earlier messages finish; saving releases exactly the edited content', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  await f.pause()
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'edit-b' })
  await queue(f.page, f.id, 'resume')
  const held = await waitQueue(f.page, f.id, q => q.messages.length === 2)
  assert.equal(held.paused, false)
  assert.deepEqual(held.editingIds, ['b'])
  assert.deepEqual(sent(f.rt), ['hang', 'echo:a'])
  await assert.rejects(queue(f.page, f.id, 'update', { id: 'b', text: 'wrong owner' }))
  await assert.rejects(queue(f.page, f.id, 'sendNow', { id: 'b' }))
  await queue(f.page, f.id, 'update', { id: 'b', editId: 'edit-b', text: 'echo:edited B' })
  const drained = await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(drained.editingIds, [])
  assert.deepEqual(sent(f.rt), ['hang', 'echo:a', 'echo:edited B', 'echo:c'])
})

test('another connection and a stale edit ID cannot release or overwrite the current edit', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b'])
  await f.pause()
  const other = await client(f.rt)
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'first' })
  for (const action of ['beginEdit', 'update']) await assert.rejects(queue(other, f.id, action, { id: 'b', editId: 'first', text: 'stolen' }))
  assert.deepEqual((await queue(other, f.id, 'endEdit', { id: 'b', editId: 'first' })).editingIds, ['b'])
  await queue(f.page, f.id, 'endEdit', { id: 'b', editId: 'first' })
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'second' })
  assert.deepEqual((await queue(f.page, f.id, 'endEdit', { id: 'b', editId: 'first' })).editingIds, ['b'])
  await assert.rejects(queue(f.page, f.id, 'update', { id: 'b', editId: 'first', text: 'stale' }))
  assert.deepEqual((await queue(f.page, f.id, 'endEdit', { id: 'b', editId: 'second' })).editingIds, [])
  assert.deepEqual(sent(f.rt), ['hang'])
})

test('a rejected edit keeps its hold and cancellation releases the original message', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b'])
  await f.pause()
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'edit-b' })
  await queue(f.page, f.id, 'resume')
  await assert.rejects(queue(f.page, f.id, 'update', { id: 'b', editId: 'edit-b', text: '' }))
  assert.deepEqual((await queue(f.page, f.id)).editingIds, ['b'])
  assert.deepEqual(sent(f.rt), ['hang'])
  await queue(f.page, f.id, 'endEdit', { id: 'b', editId: 'edit-b' })
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:b'])
})

for (const action of ['update', 'endEdit']) test(`${action} preserves a stop issued while the message is being edited`, { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b'])
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'edit-b' })
  await f.pause()
  const q = await queue(f.page, f.id, action, { id: 'b', editId: 'edit-b', ...(action === 'update' ? { text: 'echo:edited' } : {}) })
  assert.equal(q.paused, true)
  assert.deepEqual(q.editingIds, [])
  assert.equal(q.messages[0]!.text, action === 'update' ? 'echo:edited' : 'echo:b')
  assert.deepEqual(sent(f.rt), ['hang'])
})

test('disconnecting an editor pauses before releasing its hold and allows a new editor without sending stale content', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b'])
  await f.pause()
  await queue(f.page, f.id, 'beginEdit', { id: 'b', editId: 'old' })
  await queue(f.page, f.id, 'resume')
  const other = await client(f.rt)
  await f.page.close()
  await waitQueue(other, f.id, q => q.paused && q.editingIds.length === 0)
  await queue(other, f.id, 'beginEdit', { id: 'b', editId: 'new' })
  const q = await queue(other, f.id, 'update', { id: 'b', editId: 'new', text: 'echo:after reconnect' })
  assert.equal(q.paused, true)
  assert.equal(q.messages[0]!.text, 'echo:after reconnect')
  assert.deepEqual(sent(f.rt), ['hang'])
  await queue(other, f.id, 'resume')
  await waitQueue(other, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:after reconnect'])
})

test('send-if-idle sends only the new input past a paused queue and only queues during a running turn', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['old'])
  await queue(f.page, f.id, 'add', { id: 'busy', text: 'echo:busy', sendIfIdle: true })
  assert.deepEqual(sent(f.rt), ['hang'])
  assert.deepEqual(requests(f.rt, 'session/steer'), [])
  await f.pause()
  await queue(f.page, f.id, 'add', { id: 'fresh', text: 'echo:fresh', sendIfIdle: true })
  const q = await waitQueue(f.page, f.id, q => q.messages.every(m => m.id !== 'fresh'))
  assert.equal(q.paused, true)
  assert.deepEqual(q.messages.map(m => m.id), ['old', 'busy'])
  assert.deepEqual(sent(f.rt), ['hang', 'echo:fresh'])
})

test('a turn the engine refuses as busy leaves the session idle and is retried without user action', { timeout: 60_000 }, async t => {
  // 引擎占着会话却不发任何收尾事件（真实事故就停在这里）：运行中的状态必须回滚，消息自己
  // 退让一小段时间后重试，作为新一轮发出，而不是永远排队等用户再点一次
  const { rt } = await scenario(t, { env: { FAKE_ENGINE_BUSY_SENDS: '1' } })
  const page = await client(rt)
  const id = await newSession(page, rt)
  const statuses = () => page.frames
    .filter(frame => frame.direction === 'in' && frame.message.method === '_monkeyai/session/state')
    .map(frame => (frame.message.params as { state?: { status?: string } }).state?.status)
    .filter((status): status is string => status !== undefined)
  const mark = statuses().length
  await queue(page, id, 'add', { id: 'b', text: 'echo:b', sendIfIdle: true })
  const settled = await waitQueue(page, id, q => q.messages.length === 0)
  assert.equal(settled.paused, false)
  // 第一次被拒，第二次才是新一轮；全程没有 steer，被拒的那次也不留用户消息
  assert.deepEqual(sent(rt), ['echo:b', 'echo:b'])
  assert.deepEqual(requests(rt, 'session/steer'), [])
  await page.until(() => statuses().slice(mark).at(-1) === 'idle', 'the retried turn ends and the session goes idle')
  assert.ok(statuses().slice(mark).includes('running'), 'the retry runs as a new turn')
  const history = await page.request<{ messages: { role: string; parts: unknown[] }[] }>('_monkeyai/session/messages', { sessionId: id })
  assert.equal(history.messages.filter(m => m.role === 'user' && JSON.stringify(m.parts).includes('echo:b')).length, 1)
})

test('steering consumes only the selected item and preserves its queue identity in live and rebuilt history', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b', 'c'])
  await queue(f.page, f.id, 'sendNow', { id: 'c' })
  await waitQueue(f.page, f.id, q => q.messages.length === 1)
  assert.deepEqual(sent(f.rt), ['hang'])
  assert.deepEqual(requests(f.rt, 'session/steer').map(p => p.message), ['echo:c'])
  const history = async () => f.page.request<{ messages: { id: string; queueMessageId?: string; origin?: { type: string; state: string } }[] }>('_monkeyai/session/messages', { sessionId: f.id })
  await f.pause()
  const before = await history()
  const steered = before.messages.filter(m => m.origin?.type === 'steer')
  assert.equal(steered.length, 1)
  assert.equal(steered[0]!.queueMessageId, 'c')
  assert.equal(steered[0]!.origin!.state, 'applied')
  await f.page.request('session/close', { sessionId: f.id })
  rmSync(join(f.rt.profileDir, 'runtime', 'sessions', f.id, 'replay.jsonl'))
  assert.deepEqual((await history()).messages, before.messages)
})

test('暂停前插入的图片引用只留在历史，重开队列不重发', { timeout: 60_000 }, async t => {
  const { rt } = await scenario(t, { env: { FAKE_ENGINE_STEER_MODE: 'on-stop' } })
  const page = await client(rt, { origin: WEB_ORIGIN }), id = await newSession(page, rt)
  const file = join(rt.root, 'image.png')
  writeFileSync(file, 'quoted image fixture')
  await queue(page, id, 'add', { id: 'first', text: 'hang', attachments: [{ name: 'image.png', uri: pathToFileURL(file).href }], sendIfIdle: true })
  await turnStarted(page, id)
  await waitQueue(page, id, q => !q.messages.length)
  const history = async (wire: Wire) => (await wire.request<{ messages: StoredMessage[] }>('_monkeyai/session/messages', { sessionId: id })).messages
  const source = (await history(page)).find(m => m.queueMessageId === 'first')!
  const quote: MessageQuote = { sessionId: id, messageId: source.id, role: 'user', at: source.at, text: 'hang', attachments: [{ index: 0, name: 'image.png' }] }
  await queue(page, id, 'add', { id: 'steer', text: '回退到这个版本', quote })
  await queue(page, id, 'sendNow', { id: 'steer' })
  await waitQueue(page, id, q => q.messages[0]?.steer?.state === 'pending')
  const from = page.frames.length
  page.notify('session/cancel', { sessionId: id })
  await turnStarted(page, id, from) // 停止时才收到这条插话的正式回显。
  await page.request('session/close', { sessionId: id })
  const reopened = await client(rt, { origin: WEB_ORIGIN })
  const messages = (await history(reopened)).filter(m => m.origin?.type === 'steer')
  assert.equal(messages.length, 1)
  assert.equal(messages[0]!.queueMessageId, 'steer')
  assert.deepEqual(messages[0]!.origin, { type: 'steer', state: 'deferred' })
  assert.deepEqual(messages[0]!.quote, quote)
  assert.deepEqual((await queue(reopened, id)).messages, [])
  await queue(reopened, id, 'resume')
  assert.equal(sent(rt).length, 1)
  assert.equal(requests(rt, 'session/steer').length, 1)
})

test('a steer with no consumption event stays unconfirmed across close and cannot be automatically resumed', { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b'], { FAKE_ENGINE_STEER_MODE: 'missing' })
  const accepted = await queue(f.page, f.id, 'sendNow', { id: 'b' })
  assert.equal(accepted.messages[0]!.steer?.state, 'pending')
  for (const action of ['beginEdit', 'remove', 'sendNow', 'move']) await assert.rejects(queue(f.page, f.id, action, { id: 'b', editId: 'edit', beforeId: null }))
  await f.pause()
  await f.page.request('session/close', { sessionId: f.id })
  const q = await queue(f.page, f.id)
  assert.equal(q.paused, true)
  assert.equal(q.messages[0]!.steer?.state, 'unconfirmed')
  await assert.rejects(queue(f.page, f.id, 'resume'), /待确认/)
  assert.deepEqual(sent(f.rt), ['hang'])
  await queue(f.page, f.id, 'remove', { id: 'b' })
  await queue(f.page, f.id, 'add', { id: 'new', text: 'echo:new', sendIfIdle: true })
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:new'])
})

for (const restart of [false, true]) test((restart ? '重启后' : '同一运行时') + '下一轮同文插队不认领旧的待确认项，同轮同文仍按提交顺序认领', { timeout: 60_000 }, async t => {
  const { rt, cp } = await scenario(t, { env: { FAKE_ENGINE_STEER_MODE: 'on-stop', FAKE_ENGINE_DROP_STEER_ECHOES: '1' } })
  const first = await client(rt), id = await newSession(first, rt)
  const text = '回退到这个版本'
  const previous = prompt(first, id, 'hang')
  await turnStarted(first, id)
  await queue(first, id, 'add', { id: 'old', text })
  await queue(first, id, 'sendNow', { id: 'old' })
  first.notify('session/cancel', { sessionId: id })
  assert.equal((await previous).stopReason, 'cancelled')
  await waitQueue(first, id, q => q.messages[0]?.steer?.state === 'unconfirmed')
  if (restart) await rt.stop()
  const again = restart ? await launchRuntime({ root: rt.root, serverUrl: cp!.url, env: { FAKE_ENGINE_STEER_MODE: 'on-stop' } }) : rt
  try {
    const page = await client(again), current = prompt(page, id, 'hang')
    await turnStarted(page, id)
    for (const key of ['one', 'two']) await queue(page, id, 'add', { id: key, text })
    for (const key of ['two', 'one']) await queue(page, id, 'sendNow', { id: key })
    page.notify('session/cancel', { sessionId: id })
    assert.equal((await current).stopReason, 'cancelled')
    const history = await page.request<{ messages: StoredMessage[] }>('_monkeyai/session/messages', { sessionId: id })
    assert.deepEqual(history.messages.filter(m => m.origin?.type === 'steer').map(m => m.queueMessageId), ['two', 'one'])
    const remaining = await queue(page, id)
    assert.deepEqual(remaining.messages.map(m => [m.id, m.steer?.state]), [['old', 'unconfirmed']])
    assert.equal(remaining.paused, true)
    await assert.rejects(queue(page, id, 'resume'), /待确认/)
    assert.deepEqual(sent(again), ['hang', 'hang'])
  } finally { if (restart) await again.dispose() }
})

for (const mode of ['reject-stopping', 'reject-stopped']) test(`${mode}: a late rejected steer moves ahead of older queued messages and is sent once`, { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b', 'c'], { FAKE_ENGINE_STEER_MODE: mode })
  // 已知未被本轮接收的消息仍在队列里，自动转成新轮次，不再向客户端返回失败弹窗。
  await queue(f.page, f.id, 'sendNow', { id: 'c' })
  assert.equal((await f.pending).stopReason, 'end_turn')
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:c', 'echo:b'])
})

for (const mode of ['reject-stopping', 'reject-stopped']) test(`${mode}: an explicitly retried unconfirmed steer becomes a normal message after rejection`, { timeout: 60_000 }, async t => {
  const { rt, cp } = await scenario(t, { env: { FAKE_ENGINE_STEER_MODE: 'missing' } })
  const page = await client(rt)
  const id = await newSession(page, rt)
  const pending = prompt(page, id, 'hang')
  await turnStarted(page, id)
  for (const key of ['b', 'c']) await queue(page, id, 'add', { id: key, text: 'echo:' + key })
  await queue(page, id, 'sendNow', { id: 'c' })
  page.notify('session/cancel', { sessionId: id })
  assert.equal((await pending).stopReason, 'cancelled')
  await waitQueue(page, id, q => q.paused && q.messages.find(m => m.id === 'c')?.steer?.state === 'unconfirmed')
  await rt.stop()

  const again = await launchRuntime({ root: rt.root, serverUrl: cp!.url, env: { FAKE_ENGINE_STEER_MODE: mode } })
  try {
    const connection = await client(again)
    const current = prompt(connection, id, 'hang')
    await turnStarted(connection, id)
    await queue(connection, id, 'sendNow', { id: 'c' })
    assert.equal((await current).stopReason, 'end_turn')
    const remaining = await waitQueue(connection, id, q => q.messages.length === 1)
    assert.equal(remaining.paused, true, 'resending the selected message does not resume the rest of the queue')
    assert.deepEqual(remaining.messages.map(m => m.id), ['b'])
    assert.deepEqual(sent(again), ['hang', 'hang', 'echo:c'])
    assert.deepEqual(requests(again, 'session/steer').map(p => p.message), ['echo:c', 'echo:c'])
    await queue(connection, id, 'resume')
    await waitQueue(connection, id, q => q.messages.length === 0)
    assert.deepEqual(sent(again), ['hang', 'hang', 'echo:c', 'echo:b'])
  } finally {
    await again.dispose()
  }
})

test('a missing turn/stopped notification is recovered when steer confirms the engine is not running', { timeout: 15_000 }, async t => {
  const f = await fixture(t, ['b', 'c'], { FAKE_ENGINE_STEER_MODE: 'reject-stopped', FAKE_ENGINE_DROP_STOPPED: '1' })
  await queue(f.page, f.id, 'sendNow', { id: 'c' })
  assert.equal((await f.pending).stopReason, 'end_turn')
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  await f.page.until(() => {
    const last = f.page.frames.filter(frame => {
      const params = frame.message.params as { sessionId?: string; state?: { status?: string } } | undefined
      return frame.direction === 'in' && frame.message.method === '_monkeyai/session/state' && params?.sessionId === f.id && params.state?.status !== undefined
    }).at(-1)
    return (last?.message.params as { state?: { status?: string } } | undefined)?.state?.status === 'idle'
  }, 'the client receives idle after recovery and retries')
  assert.deepEqual(sent(f.rt), ['hang', 'echo:c', 'echo:b'])
  const history = await f.page.request<{ messages: { role: string; parts: unknown[] }[] }>('_monkeyai/session/messages', { sessionId: f.id })
  for (const text of ['echo:c', 'echo:b']) {
    assert.equal(history.messages.filter(m => m.role === 'user' && JSON.stringify(m.parts).includes(text)).length, 1)
  }
})

test('a steer rejected while finishing does not settle the turn without a stop confirmation', { timeout: 15_000 }, async t => {
  const f = await fixture(t, ['b', 'c'], { FAKE_ENGINE_STEER_MODE: 'reject-stopping', FAKE_ENGINE_DROP_STOPPED: '1' })
  let settled = false
  void f.pending.then(() => { settled = true })
  await queue(f.page, f.id, 'sendNow', { id: 'c' })
  await waitQueue(f.page, f.id, q => q.messages.length === 2)
  assert.equal(settled, false, 'no longer accepting steer is not a definitive stop')
  assert.deepEqual(sent(f.rt), ['hang'])
  await f.pause()
  await queue(f.page, f.id, 'resume')
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:c', 'echo:b'])
})

test('cancel stopped=true settles the turn even without a turn/stopped notification and keeps the queue paused', { timeout: 15_000 }, async t => {
  const f = await fixture(t, ['b'], { FAKE_ENGINE_DROP_STOPPED: '1' })
  await f.pause()
  const states = f.page.frames.filter(frame => frame.direction === 'in' && frame.message.method === '_monkeyai/session/state')
  assert.ok(states.some(frame => (frame.message.params as { state?: { status?: string }; finish?: boolean }).state?.status === 'interrupted' && (frame.message.params as { finish?: boolean }).finish))
  assert.deepEqual(sent(f.rt), ['hang'])
  assert.equal((await prompt(f.page, f.id, 'echo:next')).stopReason, 'end_turn')
  assert.deepEqual(sent(f.rt), ['hang', 'echo:next'])
})

test('cancel stopped=false waits for the actual stop notification before settling the turn', { timeout: 15_000 }, async t => {
  const f = await fixture(t, ['b'], { FAKE_ENGINE_CANCEL_DELAY_MS: '250' })
  let settled = false
  void f.pending.then(() => { settled = true })
  f.page.notify('session/cancel', { sessionId: f.id })
  await f.page.until(() => f.rt.engineLog().some(entry => entry.direction === 'out' && (entry.message.result as { stopped?: boolean } | undefined)?.stopped === false), 'engine cancel still pending')
  assert.equal(settled, false)
  assert.equal((await f.pending).stopReason, 'cancelled')
  await waitQueue(f.page, f.id, q => q.paused)
  assert.deepEqual(sent(f.rt), ['hang'])
})
