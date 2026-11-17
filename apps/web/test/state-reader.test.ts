/**
 * [INPUT]: 依赖真实状态读取器和可控详情快照。
 * [OUTPUT]: 验证按字段合并、文件增量推进读取下限且不冒充完整快照、旧响应拒绝、控制摘要保留及历史覆盖。
 * [POS]: 控制流与状态详情并发时的顺序回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionStateDetails, SessionStateNotification } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const empty = (eventSeq: number): SessionStateDetails => ({ sessionId: 's', eventSeq, state: { files: [], tasks: [], plan: [], resourceIds: [], resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} } } })
const notice = (eventSeq: number, stateDeferred: SessionStateNotification['stateDeferred']): SessionStateNotification => ({ sessionId: 's', eventSeq, stateDeferred, state: {}, finish: false })
function fixture() {
  const loader = createSourceLoader({})
  const { createStateReader } = loader.load(loader.source('features/sessions/state-reader.ts')) as typeof import('../src/features/sessions/state-reader')
  const reads: { resolve(value: SessionStateDetails): void; reject(error: Error): void }[] = []
  const applied: SessionStateNotification[] = [], errors: unknown[] = []
  const reader = createStateReader({ enabled: () => true, load: () => new Promise((resolve, reject) => reads.push({ resolve, reject })), apply: value => applied.push(value), failed: (_id, error) => errors.push(error) })
  return { reader, reads, applied, errors }
}
test('deferred fields merge while execution and completion information remain in the control notification', async () => {
  const f = fixture()
  const change = { ...notice(10, ['files']), state: { status: 'idle' as const, executionId: null }, finish: true, taskSummary: { agentsRunning: true } }
  assert.deepEqual(f.reader.notice(change), change)
  f.reader.notice(notice(11, ['tasks']))
  assert.equal(f.reads.length, 1)
  f.reads[0].resolve(empty(10))
  await tick()
  assert.deepEqual(f.applied[0].state, { files: [] })
  assert.equal(f.applied[0].finish, false)
  assert.equal(f.reads.length, 2)
  f.reads[1].resolve(empty(11))
  await tick()
  assert.deepEqual(f.applied[1].state, { tasks: [] })
})
test('a newer inline field satisfies the request and a late failure cannot replace it with an error', async () => {
  const f = fixture()
  f.reader.notice(notice(10, ['files']))
  f.reader.notice({ ...notice(11, []), state: { files: [] } })
  f.reads[0].reject(new Error('old failed request'))
  await tick()
  assert.deepEqual(f.applied, [])
  assert.deepEqual(f.errors, [])
  const stale = f.reader.notice({ ...notice(10, []), state: { files: [{ path: 'old', operation: 'created', toolCallId: 't', messageId: 'm' }] }, taskSummary: { agentsRunning: false } })
  assert.deepEqual(stale.state, {})
  assert.deepEqual(stale.taskSummary, { agentsRunning: false })
})
test('history coverage and account reset prevent stale detail responses from reappearing', async () => {
  const f = fixture()
  f.reader.notice(notice(10, ['tasks', 'files']))
  f.reader.cover('s', 12)
  f.reads[0].resolve(empty(10))
  await tick()
  assert.deepEqual(f.applied, [])
  f.reader.notice(notice(13, ['files']))
  f.reader.clear()
  f.reads[1].resolve(empty(13))
  await tick()
  assert.deepEqual(f.applied, [])
})
test('file deltas reject stale snapshots but keep the pending full read until it catches up', async () => {
  const f = fixture()
  const changed = { path: 'new.md', operation: 'created' as const, toolCallId: 'write', messageId: 'reply' }
  const unseen = { ...changed, path: 'unseen.md', toolCallId: 'previous' }
  f.reader.notice(notice(10, ['files']))
  f.reader.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'write' }, _meta: { eventSeq: 12, fileChanges: [changed] } })
  assert.deepEqual(f.reader.notice({ ...notice(11, []), state: { files: [] } }).state, {}, 'a stale inline snapshot must not erase the delta')
  f.reads[0].resolve(empty(10))
  await tick()
  assert.equal(f.applied.length, 0, 'the old full response must not be applied')
  assert.equal(f.reads.length, 2, 'a delta does not replace the full read of unseen records')
  f.reads[1].resolve({ ...empty(12), state: { ...empty(12).state, files: [unseen, changed] } })
  await tick()
  assert.deepEqual(f.applied.map(value => value.state), [{ files: [unseen, changed] }])
  assert.deepEqual(f.errors, [])
})

test('an empty file delta does not advance the full snapshot revision', async () => {
  const f = fixture()
  f.reader.notice(notice(10, ['files']))
  f.reader.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'failed' }, _meta: { eventSeq: 12, fileChanges: [] } })
  f.reads[0].resolve(empty(10))
  await tick()
  assert.deepEqual(f.applied.map(value => value.state), [{ files: [] }])
  assert.equal(f.reads.length, 1)
})

test('file and plan updates on the incremental channel participate in the same field versions', async () => {
  const f = fixture()
  f.reader.notice(notice(10, ['files', 'plan']))
  f.reader.update({ sessionId: 's', update: { sessionUpdate: 'plan', entries: [] }, _meta: { eventSeq: 12, updateIndex: 0 } })
  f.reader.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't' }, _meta: { eventSeq: 12, updateIndex: 1, files: [] } })
  f.reads[0].resolve(empty(10))
  await tick()
  assert.deepEqual(f.applied, [])
  assert.equal(f.reader.update({ sessionId: 's', update: { sessionUpdate: 'plan', entries: [] }, _meta: { eventSeq: 11 } }), null)
  const filtered = f.reader.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't' }, _meta: { eventSeq: 11, files: [], messageFiles: [] } })
  assert.equal(filtered?._meta?.files, undefined)
  assert.deepEqual(filtered?._meta?.messageFiles, [])
})
