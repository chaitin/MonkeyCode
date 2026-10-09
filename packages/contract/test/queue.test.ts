import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { client, newSession, prompt, scenario, turnStarted } from '../src/harness.ts'
import type { RuntimeProcess } from '../src/launch.ts'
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

for (const mode of ['reject-stopping', 'reject-stopped']) test(`${mode}: a late rejected steer moves ahead of older queued messages and is sent once`, { timeout: 60_000 }, async t => {
  const f = await fixture(t, ['b', 'c'], { FAKE_ENGINE_STEER_MODE: mode })
  // The rejection is returned to this request; the runtime retries the message
  // as a new turn once it processes the preceding turn/stopped notification.
  const rejected = await f.page.call('_monkeyai/session/queue', { sessionId: f.id, action: 'sendNow', id: 'c' })
  assert.ok('error' in rejected)
  assert.match(rejected.error.message, /Session is (no longer accepting steer messages|not running)/)
  assert.equal((await f.pending).stopReason, 'end_turn')
  await waitQueue(f.page, f.id, q => q.messages.length === 0)
  assert.deepEqual(sent(f.rt), ['hang', 'echo:c', 'echo:b'])
})
