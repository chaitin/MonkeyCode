/**
 * [INPUT]: 依赖真实会话转换、历史快照与文件改动通知。
 * [OUTPUT]: 验证增量合并、回复归属、路径去重、删除移动、设备引用、迟到增量不回退全局清单且保留回复归属，以及快照恢复。
 * [POS]: 文件变更同步回归，无宿主或网络依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionFileChange, SessionHistoryPage } from '@monkeyai/protocol'
import { applyPage, applyState, applyUpdate, emptyView, replayable, type BufferedEvent } from '../src/features/sessions/transcript.ts'

const file = (path: string, toolCallId = 'write', messageId = 'reply', operation: SessionFileChange['operation'] = 'updated'): SessionFileChange =>
  ({ path, toolCallId, messageId, operation })
const delta = (changes: SessionFileChange[], eventSeq = 1): SessionNotification => ({
  sessionId: 's',
  update: { sessionUpdate: 'tool_call_update', toolCallId: changes[0]?.toolCallId ?? 'write', status: 'completed' },
  _meta: { messageId: changes[0]?.messageId ?? 'reply', eventSeq, updateIndex: 0, fileChanges: changes },
}) as unknown as SessionNotification

test('file deltas preserve unrelated records and replace a path in its original position', () => {
  const first = file('/work/first.md', 'old', 'old-reply')
  const second = file('/work/second.md', 'second')
  const initial = { ...emptyView('s', '/work'), files: [first, second] }
  const updated = file(first.path, 'edit')
  const added = file('/work/third.md', 'edit', 'reply', 'created')
  const view = applyUpdate(initial, delta([updated, added]))
  assert.deepEqual(view.files, [updated, second, added])
  assert.deepEqual(view.messages[0].files, [updated, added])
  assert.deepEqual(initial.files, [first, second], 'do not mutate the prior snapshot')
})

test('later replies retain the older reply file record while the session tracks the latest edit', () => {
  const original = file('/work/report.md', 'old-write', 'old-reply', 'created')
  const initial = { ...emptyView('s', '/work'), files: [original], messages: [{ id: 'old-reply', role: 'assistant' as const, at: 0, parts: [], files: [original] }] }
  const edited = file(original.path, 'edit')
  let view = applyUpdate(initial, delta([edited], 2))
  const next = file('/work/notes.md', 'write-notes')
  view = applyUpdate(view, delta([next], 3))
  assert.deepEqual(view.files, [edited, next])
  assert.deepEqual(view.messages.find(message => message.id === 'old-reply')!.files, [original])
  assert.deepEqual(view.messages.find(message => message.id === 'reply')!.files, [edited, next])
})

test('duplicate and older file events cannot undo the newest edit', () => {
  const old = delta([file('/work/report.md', 'old')], 1)
  const latest = delta([file('/work/report.md', 'new')], 2)
  const view = applyUpdate(applyUpdate(emptyView('s', '/work'), old), latest)
  assert.equal(applyUpdate(view, old), view)
  assert.equal(applyUpdate(view, latest), view)
})

test('deleted paths remain available for viewing changes and a move keeps both paths', () => {
  const old = file('/work/old.md', 'write', 'reply', 'created')
  const initial = applyUpdate(emptyView('s', '/work'), delta([old]))
  const removed = file(old.path, 'move', 'reply', 'deleted')
  const created = file('/work/new.md', 'move', 'reply', 'created')
  const view = applyUpdate(initial, delta([removed, created], 2))
  assert.deepEqual(view.files, [removed, created])
  assert.deepEqual(view.messages[0].files, [removed, created])
})

test('Windows drive and UNC paths merge without case duplicates while POSIX paths keep their case', () => {
  for (const [first, next] of [
    ['C:\\Work\\Report.md', 'c:\\work\\REPORT.md'],
    ['\\\\Server\\Share\\Report.md', '//server/share/REPORT.md'],
  ]) {
    const initial = applyUpdate(emptyView('s', 'C:\\Work'), delta([file(first)]))
    const updated = file(next, 'edit')
    const view = applyUpdate(initial, delta([updated], 2))
    assert.deepEqual(view.files, [updated])
    assert.deepEqual(view.messages[0].files, [updated])
  }
  const view = applyUpdate(emptyView('s', '/work'), delta([file('/work/A.md'), file('/work/a.md')]))
  assert.equal(view.files.length, 2)
})

test('a file delta retains the execution device reference', () => {
  const changed = { ...file('C:\\Work\\report.md'), fileRef: { serverId: 'server', userId: 'user', machineId: 'machine', sessionId: 's', path: 'report.md' } }
  const view = applyUpdate(emptyView('s', 'C:\\Work'), delta([changed]))
  assert.deepEqual(view.files[0].fileRef, changed.fileRef)
  assert.deepEqual(view.messages[0].files![0].fileRef, changed.fileRef)
})

test('an older delta may fill its reply record without rolling back a newer session file snapshot', () => {
  const old = file('/work/report.md', 'old-edit', 'old-reply')
  const latest = file(old.path, 'latest-edit', 'latest-reply')
  const initial = { ...emptyView('s', '/work'), messages: [{ id: 'old-reply', role: 'assistant' as const, at: 0, parts: [] }] }
  const snapshot = applyState(initial, { sessionId: 's', state: { files: [latest] }, eventSeq: 20, finish: false })
  const view = applyUpdate(snapshot, delta([old], 15))
  assert.deepEqual(view.files, [latest])
  assert.deepEqual(view.messages.find(message => message.id === 'old-reply')!.files, [old])
})

test('while viewing an older interval only the session file index advances', () => {
  const initial = { ...emptyView('s', '/work'), newerCursor: 'newer', files: [file('/work/old.md', 'old', 'old-reply')] }
  const changed = file('/work/new.md')
  const view = applyUpdate(initial, delta([changed]))
  assert.deepEqual(view.files, [...initial.files, changed])
  assert.deepEqual(view.messages, [])
  assert.equal(view.newMessages, true)
})

test('a reconnect snapshot restores the full index before buffered file deltas are replayed', () => {
  const first = file('/work/first.md', 'first')
  const second = file('/work/second.md', 'second')
  const page: SessionHistoryPage = {
    session: { id: 's', cwd: '/work', mode: 'auto', status: 'running', createdAt: '', updatedAt: '', files: [first, second] },
    messages: [{ id: 'reply', role: 'assistant', at: 0, parts: [], files: [first, second] }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 2,
  }
  const updated = file(first.path, 'latest')
  const buffered: BufferedEvent[] = [
    { type: 'update', seq: 1, value: delta([file('/work/obsolete.md')], 1) },
    { type: 'update', seq: 3, value: delta([updated], 3) },
  ]
  let view = applyPage(emptyView('s', '/work'), page, 'latest', buffered)
  for (const event of replayable(buffered, page.eventSeq)) {
    if (event.type === 'update') view = applyUpdate(view, event.value)
  }
  assert.deepEqual(view.files, [updated, second])
  assert.deepEqual(view.messages[0].files, [updated, second])
  const reset = applyState(view, { sessionId: 's', state: { files: [second] }, eventSeq: 4, finish: false })
  assert.deepEqual(reset.files, [second], 'a full state remains authoritative rather than becoming another delta')
})
