import { test } from 'node:test'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './sessions.ts'
import { REPLAY_VERSION } from './session-projector.ts'
import type { SessionInfo, SessionEvent, StoredMessage } from '@monkeyai/protocol'

const metadata = (id = 'session'): SessionInfo => ({
  id,
  cwd: '/workspace',
  mode: 'auto',
  status: 'created',
  model: 'server-id',
  createdAt: '2026-09-08T00:00:00Z',
  updatedAt: '2026-09-08T00:00:00Z',
})
const lines = (path: string) =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
const messageText = (message: StoredMessage | undefined) => message?.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-jsonl-'))
  const store = new SessionStore(root)
  t.after(() => {
    store.flushAll()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, store, path: (file: string) => join(root, 'runtime', 'sessions', 'session', file) }
}
function startTurn(store: SessionStore, text: string) {
  store.record('session', { direction: 'out', message: { jsonrpc: '2.0', id: 1, method: 'session/sendMessage', params: { session_id: 'session', message: text } } })
}

test('reopening old sessions preserves choices while removing infrastructure tool filters', t => {
  const f = fixture(t)
  f.store.create(metadata())
  const resourcePreferences = { enabled: { review: false }, tool_states: { docs: { write: false } }, connector_bindings: {}, builtin_tools: { blacklist: ['Write', 'ToolSearch', 'ToolLoad', 'SkillLoad'] } }
  writeFileSync(f.path('meta.json'), JSON.stringify({ ...metadata(), resourcePreferences, resourcePreferencesRevision: 4 }))
  const reopened = new SessionStore(f.root)
  const session = reopened.get('session')!
  assert.deepEqual(session.resourcePreferences, { ...resourcePreferences, builtin_tools: { blacklist: ['Write'] } })
  assert.equal(session.resourcePreferencesRevision, 4)
})
test('capability payloads survive a reopen, and an old design session becomes a session naming the design capability', t => {
  const f = fixture(t)
  f.store.create({ ...metadata(), capabilities: { drawing: { kind: 'deck', taskDir: '.drawing/session' } } })
  f.store.flushAll()
  assert.deepEqual(new SessionStore(f.root).get('session')?.capabilities, { drawing: { kind: 'deck', taskDir: '.drawing/session' } })
  const design = { designType: 'prototype', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null, phase: 'BRIEFING', designSessionId: 'session', canvasId: 'canvas-1', localDesignPath: '.monkeyai/design/canvas-1', snapshot: { localVersion: 0, remoteVersion: 0, status: 'local' }, provider: { status: 'unavailable' }, styleDecision: 'skipped' }
  const { capabilities: _none, ...plain } = metadata()
  writeFileSync(f.path('meta.json'), JSON.stringify({ ...plain, design }))
  assert.deepEqual(new SessionStore(f.root).get('session')?.capabilities, { design })
})
function event(store: SessionStore, type: string, data: Record<string, unknown>, toolCallId?: string) {
  store.record('session', {
    direction: 'in',
    message: { jsonrpc: '2.0', method: 'event/stream', params: { session_id: 'session', type, data, ...(toolCallId ? { tool_call_id: toolCallId } : {}) } },
  })
}
function stop(store: SessionStore) {
  store.record('session', { direction: 'in', message: { jsonrpc: '2.0', method: 'turn/stopped', params: { session_id: 'session', stop_reason: 'complete' } } })
}
function turn(store: SessionStore, text: string) {
  startTurn(store, text)
  event(store, 'model_delta', { text: `reply ${text}` })
  stop(store)
}

test('history already at the current replay version keeps its checkpoint and replay when opened', async t => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'hello')
  f.store.release('session')
  const meta = JSON.parse(readFileSync(f.path('meta.json'), 'utf8'))
  const records = lines(f.path('replay.jsonl')).map(record => ({ ...record, version: REPLAY_VERSION }))
  const replay = records.map(record => JSON.stringify(record) + '\n').join('')
  const saved = JSON.stringify({ ...meta, replay_version: REPLAY_VERSION, replay_bytes: Buffer.byteLength(replay) }) + '\n'
  writeFileSync(f.path('replay.jsonl'), replay)
  writeFileSync(f.path('meta.json'), saved)
  const events = readFileSync(f.path('events.jsonl'), 'utf8')
  const reopened = new SessionStore(f.root)
  await reopened.prepare('session')
  assert.deepEqual(reopened.page('session').messages, records.map(record => record.message))
  reopened.release('session')
  assert.equal(readFileSync(f.path('meta.json'), 'utf8'), saved, 'opening old history must preserve its checkpoint and cursor generation')
  assert.equal(readFileSync(f.path('replay.jsonl'), 'utf8'), replay)
  assert.equal(readFileSync(f.path('events.jsonl'), 'utf8'), events)
})

test('generated session titles replace prompt placeholders and recover without adding transcript messages', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'Please help with this task')
  assert.equal(f.store.get('session')?.titleSource, 'prompt')
  event(f.store, 'session_summary', { summary: '  Fix login  ' })
  assert.equal(f.store.get('session')?.title, 'Fix login')
  assert.equal(f.store.get('session')?.titleSource, 'agent')
  event(f.store, 'session_summary', { summary: ' ' })
  assert.equal(f.store.get('session')?.title, 'Fix login')
  stop(f.store)
  const messages = f.store.page('session').messages
  event(f.store, 'session_summary', { summary: 'Fix login and add coverage' })
  assert.deepEqual(f.store.page('session').messages, messages)
  const journal = readFileSync(f.path('events.jsonl'), 'utf8')
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const reopened = new SessionStore(f.root)
  const page = reopened.page('session')
  assert.equal(page.session.title, 'Fix login and add coverage')
  assert.deepEqual(page.messages, messages)
  assert.equal(readFileSync(f.path('events.jsonl'), 'utf8'), journal)
  reopened.release('session')
})

test('manual titles survive later engine summaries and replay rebuilding', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'First prompt')
  event(f.store, 'session_summary', { summary: 'Generated title' })
  f.store.setState('session', { title: 'My task', titleSource: 'user' })
  event(f.store, 'session_summary', { summary: 'Later generated title' })
  assert.equal(f.store.get('session')?.title, 'My task')
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const reopened = new SessionStore(f.root)
  assert.equal(reopened.page('session').session.title, 'My task')
  assert.equal(reopened.get('session')?.titleSource, 'user')
  reopened.release('session')
})

test('generated titles are recovered from the event log after a manual rename', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'First   prompt')
  turn(f.store, 'Second prompt')
  f.store.setState('session', { title: 'My task', titleSource: 'user' })
  assert.deepEqual(f.store.generatedTitle('session'), { title: 'First prompt', titleSource: 'prompt' })
  event(f.store, 'session_summary', { summary: 'Generated title' })
  event(f.store, 'session_summary', { summary: ' Later generated title ' })
  assert.deepEqual(f.store.generatedTitle('session'), { title: 'Later generated title', titleSource: 'agent' })
  f.store.release('session')
})

test('Raw engine messages append once, replay combines chunks and meta contains no message bodies', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'user input')
  for (const text of ['hello', ' 世界\nnext']) event(f.store, 'model_delta', { text: text })
  event(f.store, 'thinking_delta', { text: 'thought' })
  event(f.store, 'tool_call', { id: 'tool', name: 'Read', input: { path: '/file' } })
  event(f.store, 'tool_result', { content: 'result' }, 'tool')
  stop(f.store)
  assert.deepEqual(readdirSync(join(f.root, 'runtime', 'sessions', 'session')).sort(), ['events.jsonl', 'meta.json', 'replay.jsonl'])
  const events = lines(f.path('events.jsonl')) as SessionEvent[]
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  )
  assert.equal(events.filter((e) => e.message.method === 'event/stream').length, 5)
  assert.equal(lines(f.path('replay.jsonl')).length, 2)
  const page = f.store.page('session')
  assert.deepEqual(page.messages[1].parts, [
    { type: 'text', text: 'hello 世界\nnext' },
    { type: 'thought', text: 'thought' },
    { type: 'tool_call', toolCallId: 'tool' },
  ])
  assert.equal(page.toolCalls.tool.output, 'result')
  assert.equal(page.toolCalls.tool.status, 'completed')
  const meta = JSON.parse(readFileSync(f.path('meta.json'), 'utf8'))
  assert.equal(meta.message_count, 2)
  assert.equal('messages' in meta, false)
  assert.equal(meta.replay_applied_seq, events.length)
})

test('interleaved text, thoughts and parallel tools retain their order live and after replay rebuild', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'question')
  event(f.store, 'thinking_delta', { text: 'plan' })
  event(f.store, 'model_delta', { text: 'Before ' })
  event(f.store, 'model_delta', { text: 'tools' })
  event(f.store, 'tool_call', { id: 'first', name: 'First' })
  event(f.store, 'model_delta', { text: 'Between tools' })
  event(f.store, 'tool_call', { id: 'second', name: 'Second' })
  event(f.store, 'tool_result', { content: 'second result' }, 'second')
  event(f.store, 'thinking_delta', { text: 'review' })
  event(f.store, 'model_delta', { text: 'After tools' })
  const snapshot = f.store.page('session')
  event(f.store, 'tool_result', { content: 'first result' }, 'first')
  event(f.store, 'model_delta', { text: ' done' })
  assert.deepEqual(snapshot.messages[1].parts.at(-1), { type: 'text', text: 'After tools' })
  assert.equal(snapshot.toolCalls.first.status, 'in_progress', 'tool updates must not mutate an earlier history snapshot')
  assert.equal(snapshot.toolCalls.first.output, undefined)
  const live = f.store.page('session')
  assert.deepEqual(live.messages[1].parts, [
    { type: 'thought', text: 'plan' },
    { type: 'text', text: 'Before tools' },
    { type: 'tool_call', toolCallId: 'first' },
    { type: 'text', text: 'Between tools' },
    { type: 'tool_call', toolCallId: 'second' },
    { type: 'thought', text: 'review' },
    { type: 'text', text: 'After tools done' },
  ])
  stop(f.store)
  assert.deepEqual(f.store.page('session').messages, live.messages)
  assert.deepEqual(lines(f.path('replay.jsonl'))[1].message.parts, live.messages[1].parts)
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const rebuilt = new SessionStore(f.root)
  assert.deepEqual(rebuilt.page('session').messages, live.messages)
  assert.equal(rebuilt.page('session').toolCalls.first.output, 'first result')
  rebuilt.release('session')
})

test('a reply carries its own timestamp instead of the moment the prompt was sent', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  const at = (second: number) => `2026-09-08T00:00:${String(second).padStart(2, '0')}.000Z`
  const record = (at: string, message: Record<string, unknown>, direction: 'in' | 'out' = 'in') => f.store.record('session', { at, direction, message: { jsonrpc: '2.0', ...message } as any })
  const stream = (at: string, type: string, data: Record<string, unknown>) => record(at, { method: 'event/stream', params: { session_id: 'session', type, data } })
  record(at(1), { id: 1, method: 'session/sendMessage', params: { session_id: 'session', message: 'question' } }, 'out')
  record(at(2), { method: 'turn/started', params: { session_id: 'session' } })
  stream(at(9), 'model_delta', { text: 'reply' })
  stream(at(12), 'model_delta', { text: ' continued' })
  record(at(20), { method: 'turn/stopped', params: { session_id: 'session', stop_reason: 'complete' } })
  const [prompt, reply] = f.store.page('session').messages
  assert.equal(prompt.at, Date.parse(at(1)))
  assert.equal(reply.at, Date.parse(at(12)), 'the reply follows its last piece of content')
})

test('byte cursors page through a long conversation exactly once and remain stable during append', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  for (let i = 0; i < 400; i++) turn(f.store, `message-${i}-你好`)
  let page = f.store.page('session', { limit: 32 })
  const ids = new Set(page.messages.map((m) => m.id))
  turn(f.store, 'appended-after-first-page')
  while (page.olderCursor) {
    page = f.store.page('session', { limit: 32, cursor: page.olderCursor })
    for (const message of page.messages) {
      assert.equal(ids.has(message.id), false)
      ids.add(message.id)
    }
  }
  assert.equal(ids.size, 800)
  assert.equal(f.store.list()[0].id, 'session')
})

test('the outline lists every user turn with a cursor that loads that turn and its reply, grows incrementally and survives rebuilds', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  for (let i = 0; i < 30; i++) turn(f.store, `question-${i}  with   spaces`)
  const outline = f.store.outline('session')
  assert.equal(outline.entries.length, 30)
  assert.deepEqual(outline.entries.map((entry) => entry.text), Array.from({ length: 30 }, (_, i) => `question-${i} with spaces`), 'text is whitespace-collapsed')
  for (const [i, entry] of outline.entries.entries()) {
    const page = f.store.page('session', { limit: 4, cursor: entry.cursor!, direction: 'newer' })
    assert.equal(page.messages[0].id, entry.id, 'reading forward from the cursor starts with the turn itself')
    assert.equal(messageText(page.messages[1]), `reply question-${i}  with   spaces`, 'followed by its reply')
    assert.equal(page.newerCursor === null, i >= 28, 'a page of four messages reaches the end only from the last two turns')
    if (i > 0) assert.equal(f.store.page('session', { limit: 2, cursor: entry.cursor! }).messages.at(-1)!.id, outline.entries[i - 1].id.replace('u-', 'a-'), 'reading backward from the cursor ends with the previous reply')
  }
  // 追加一轮后它也有自己的游标；进行中的轮次还没写进 replay，没有游标
  turn(f.store, 'appended')
  startTurn(f.store, 'live')
  const grown = f.store.outline('session')
  assert.deepEqual(grown.entries.slice(-2).map((entry) => [entry.text, entry.cursor === null]), [['appended', false], ['live', true]])
  assert.equal(grown.entries.length, 32)
  assert.equal(messageText(f.store.page('session', { limit: 4 }).messages[0]), 'appended', 'the latest page still shows the previous turn')
  stop(f.store)
  // 投影重建后游标换代，索引重新扫描，条目和定位都仍然成立
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const rebuilt = new SessionStore(f.root)
  const again = rebuilt.outline('session')
  assert.deepEqual(again.entries.map((entry) => entry.id), grown.entries.map((entry) => entry.id))
  assert.equal(rebuilt.page('session', { limit: 2, cursor: again.entries[5].cursor!, direction: 'newer' }).messages[0].id, again.entries[5].id)
  assert.throws(() => rebuilt.page('session', { cursor: grown.entries[5].cursor! }), /expired/)
  rebuilt.release('session')
})

test('pages read forward from a cursor line up with backward pages, reach the pending turn and reject mid-record offsets', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  for (let i = 0; i < 30; i++) turn(f.store, `message-${i}`)
  startTurn(f.store, 'live')
  const latest = f.store.page('session', { limit: 6 })
  assert.equal(latest.newerCursor, null, 'the latest page is at the end')
  assert.equal(messageText(latest.messages.at(-2)), 'live', 'and includes the pending turn')
  const older = f.store.page('session', { limit: 6, cursor: latest.olderCursor! })
  assert.equal(older.newerCursor, latest.olderCursor, 'a backward page hands back the boundary it started from')
  const forward = f.store.page('session', { limit: 6, cursor: older.olderCursor!, direction: 'newer' })
  assert.deepEqual(forward.messages.map((m) => m.id), older.messages.map((m) => m.id), 'reading forward from the older boundary yields the same page')
  assert.equal(forward.newerCursor, older.newerCursor)
  assert.equal(forward.olderCursor, older.olderCursor)
  // 顺着读到底：最后一页带上进行中的轮次，游标结束
  const ids = new Set(forward.messages.map((m) => m.id))
  let cursor = forward.newerCursor
  let last = forward
  while (cursor) {
    last = f.store.page('session', { limit: 4, cursor, direction: 'newer' })
    for (const message of last.messages) {
      assert.equal(ids.has(message.id), false, 'no message is served twice')
      ids.add(message.id)
    }
    cursor = last.newerCursor
  }
  assert.equal(messageText(last.messages.at(-2)), 'live')
  assert.equal(ids.size, older.messages.length + latest.messages.length)
  // 游标落在文件尾时只有进行中的轮次；起点不是记录边界的游标被拒绝
  const tail = f.store.page('session', { limit: 2 })
  assert.deepEqual(f.store.page('session', { cursor: tail.olderCursor!, direction: 'newer' }).messages.map((m) => messageText(m)), ['live', ''])
  const raw = JSON.parse(Buffer.from(older.olderCursor!, 'base64url').toString('utf8'))
  const mid = Buffer.from(JSON.stringify({ ...raw, offset: raw.offset + 1 })).toString('base64url')
  assert.throws(() => f.store.page('session', { cursor: mid, direction: 'newer' }), /boundary/)
  assert.throws(() => f.store.page('session', { direction: 'sideways' as never }), /direction/)
})

test('an active turn is included once and does not reappear after being finalized between pages', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'old')
  startTurn(f.store, 'live')
  event(f.store, 'model_delta', { text: 'live reply' })
  const page = f.store.page('session', { limit: 2 })
  assert.equal(page.messages.length, 2)
  assert.equal(messageText(page.messages[0]), 'live')
  stop(f.store)
  const older = f.store.page('session', { limit: 2, cursor: page.olderCursor! })
  assert.equal(messageText(older.messages[0]), 'old')
  assert.equal(older.olderCursor, null)
})

test('replay is rebuilt from raw messages when missing or truncated', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  const expected = f.store.page('session').messages
  const before = readFileSync(f.path('events.jsonl'), 'utf8')
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const recovered = new SessionStore(f.root)
  assert.deepEqual(recovered.page('session').messages, expected)
  recovered.release('session')
  writeFileSync(f.path('replay.jsonl'), '')
  const rebuilt = new SessionStore(f.root)
  assert.deepEqual(rebuilt.page('session').messages, expected)
  assert.equal(readFileSync(f.path('events.jsonl'), 'utf8'), before)
  assert.equal(lines(f.path('replay.jsonl')).length, 2)
  rebuilt.release('session')
})

test('a process crash preserves streamed content, truncates partial tails and marks the turn interrupted', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'completed')
  startTurn(f.store, 'pending')
  event(f.store, 'model_delta', { text: 'durable delta' })
  event(f.store, 'tool_call', { id: 'unfinished', name: 'Read' })
  f.store.release('session')
  appendFileSync(f.path('events.jsonl'), '{"partial":')
  appendFileSync(f.path('replay.jsonl'), 'uncommitted garbage')
  const recovered = new SessionStore(f.root)
  const page = recovered.page('session')
  assert.equal(page.session.status, 'interrupted')
  assert.equal(messageText(page.messages.at(-1)), 'durable delta')
  assert.equal(page.messages.length, 4)
  assert.equal(page.toolCalls.unfinished.status, 'failed')
  assert.ok(page.toolCalls.unfinished.endedAt)
  assert.equal(lines(f.path('replay.jsonl')).length, 4)
  const eventCount = lines(f.path('events.jsonl')).length
  recovered.release('session')
  const again = new SessionStore(f.root)
  again.page('session')
  assert.equal(lines(f.path('events.jsonl')).length, eventCount)
  again.release('session')
})

test('recovery redoes completed events beyond a stale checkpoint, not a second copy of replay', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  const checkpoint = readFileSync(f.path('meta.json'))
  turn(f.store, 'completed')
  f.store.release('session')
  writeFileSync(f.path('meta.json'), checkpoint)
  const recovered = new SessionStore(f.root)
  assert.equal(recovered.page('session').messages.length, 2)
  assert.equal(lines(f.path('replay.jsonl')).length, 2)
  recovered.release('session')
})

test('deleting a session removes its files and pending writes without affecting other sessions', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  f.store.create(metadata('other'))
  startTurn(f.store, 'pending')
  event(f.store, 'model_delta', { text: 'partial' })
  f.store.delete('session')
  f.store.flushAll()
  assert.equal(existsSync(join(f.root, 'runtime', 'sessions', 'session')), false)
  assert.equal(f.store.get('session'), null)
  assert.deepEqual(
    new SessionStore(f.root).list().map((s) => s.id),
    ['other'],
  )
})

test('invalid cursors, path traversal and non-session credential messages are rejected', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  assert.throws(() => f.store.page('session', { cursor: 'garbage' }))
  assert.throws(() => f.store.get('../outside'))
  const size = statSync(f.path('events.jsonl')).size
  assert.throws(() =>
    f.store.record('session', { direction: 'out', message: { jsonrpc: '2.0', id: 2, method: 'session/create', params: { model_config: { api_key: 'do-not-log' } } } }),
  )
  assert.equal(statSync(f.path('events.jsonl')).size, size)
})

test('listing does not scan or load the event or replay bodies of healthy sessions', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  f.store.release('session')
  // A corrupt committed body would throw if listing tried to parse it.
  writeFileSync(f.path('events.jsonl'), 'not JSON\n')
  writeFileSync(f.path('replay.jsonl'), 'not JSON\n')
  const store = new SessionStore(f.root)
  assert.equal(store.list()[0].title, 'saved')
})

test('reading the newest page does not read a multi-megabyte history prefix', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'x'.repeat(4 * 1024 * 1024))
  event(f.store, 'model_delta', { text: 'large prompt received' })
  stop(f.store)
  turn(f.store, 'recent')
  f.store.release('session')
  const store = new SessionStore(f.root)
  let readBytes = 0
  const read = fs.readSync
  t.mock.method(fs, 'readSync', (...args: Parameters<typeof fs.readSync>) => {
    const n = read(...args)
    readBytes += n
    return n
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(store.page('session', { limit: 2 }).messages.map(messageText), ['recent', 'reply recent'])
    assert.ok(readBytes < 64 * 1024, `Read ${readBytes} bytes for two small messages`)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    store.release('session')
  }
})

test('healthy history reads and release never write, truncate, or fsync session files', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  f.store.release('session')
  const store = new SessionStore(f.root)
  for (const method of ['fsyncSync', 'writeFileSync', 'truncateSync'] as const) {
    t.mock.method(fs, method, () => { throw new Error(`Unexpected ${method} while reading history`) })
  }
  syncBuiltinESMExports()
  try {
    assert.deepEqual(store.page('session').messages.map(messageText), ['saved', 'reply saved'])
    assert.deepEqual(store.page('session').messages.map(messageText), ['saved', 'reply saved'])
    store.release('session')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('reading a pending turn does not force a checkpoint or change its live content', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'pending')
  event(f.store, 'model_delta', { text: 'still streaming' })
  const checkpoint = readFileSync(f.path('meta.json'), 'utf8')
  t.mock.method(fs, 'fsyncSync', () => { throw new Error('History reads must not flush pending writes') })
  syncBuiltinESMExports()
  try {
    assert.equal(messageText(f.store.page('session').messages.at(-1)), 'still streaming')
    assert.equal(readFileSync(f.path('meta.json'), 'utf8'), checkpoint)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  f.store.flush('session')
  assert.notEqual(readFileSync(f.path('meta.json'), 'utf8'), checkpoint, 'explicit checkpointing still persists pending events')
})

test('the page budget stops before decoding an oversized older record, without losing its cursor', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  const large = '界'.repeat(3 * 1024 * 1024)
  turn(f.store, large)
  turn(f.store, 'recent')
  let largestParsed = 0
  const parse = JSON.parse
  t.mock.method(JSON, 'parse', (text: string, ...args: any[]) => {
    largestParsed = Math.max(largestParsed, Buffer.byteLength(text))
    return parse(text, ...args)
  })
  let page
  try {
    page = f.store.page('session', { limit: 100 })
    assert.deepEqual(page.messages.map(messageText), ['recent', 'reply recent'])
    assert.ok(largestParsed < 64 * 1024, `Decoded ${largestParsed} bytes for two small messages`)
    assert.ok(page.olderCursor)
  } finally {
    t.mock.restoreAll()
  }
  const older = f.store.page('session', { cursor: page!.olderCursor! })
  assert.equal(messageText(older.messages[0]), 'reply ' + large, 'an oversized first record remains reachable')
  const oldest = f.store.page('session', { cursor: older.olderCursor! })
  assert.equal(messageText(oldest.messages[0]), large)
  assert.equal(oldest.olderCursor, null)
})

test('a killed writer recovers events that were not yet checkpointed', (t) => {
  const f = fixture(t)
  const code = `import { SessionStore } from ${JSON.stringify(new URL('./sessions.ts', import.meta.url).href)};
    const store = new SessionStore(${JSON.stringify(f.root)});
    store.create(${JSON.stringify(metadata())});
    process.on('exit', () => store.flushAll());
    store.record('session', {direction:'out',message:{jsonrpc:'2.0',id:1,method:'session/sendMessage',params:{session_id:'session',message:'before crash'}}});
    store.record('session', {direction:'in',message:{jsonrpc:'2.0',method:'event/stream',params:{session_id:'session',type:'model_delta',data:{text:'survives process death'}}}});
    process.kill(process.pid, 'SIGKILL');`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
  assert.ifError(child.error)
  // Windows self-termination uses TerminateProcess(..., 1), without a POSIX signal.
  assert.equal(child.signal, process.platform === 'win32' ? null : 'SIGKILL', child.stderr)
  assert.equal(child.status, process.platform === 'win32' ? 1 : null, child.stderr)
  const checkpoint = JSON.parse(readFileSync(f.path('meta.json'), 'utf8'))
  assert.ok(checkpoint.last_event_seq < lines(f.path('events.jsonl')).at(-1).seq, 'The writer must die before its exit handler checkpoints pending events')
  const recovered = new SessionStore(f.root)
  assert.equal(messageText(recovered.page('session').messages.at(-1)), 'survives process death')
  assert.equal(recovered.get('session')?.status, 'interrupted')
  recovered.release('session')
})

test('corruption in a complete event is surfaced instead of silently losing history', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  f.store.release('session')
  const data = readFileSync(f.path('events.jsonl'), 'utf8').split('\n')
  data[1] = 'not-json'
  writeFileSync(f.path('events.jsonl'), data.join('\n'))
  rmSync(f.path('replay.jsonl'))
  assert.throws(() => new SessionStore(f.root).get('session'))
  assert.ok(readFileSync(f.path('events.jsonl'), 'utf8').includes('not-json'))
})

test('local state changes and interrupted recovery never fabricate engine messages', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'first')
  event(f.store, 'model_delta', { text: 'partial' })
  const before = readFileSync(f.path('events.jsonl'), 'utf8')
  const revision = f.store.sequence('session')
  f.store.setState('session', { title: 'Custom title', status: 'interrupted' }, true)
  assert.equal(readFileSync(f.path('events.jsonl'), 'utf8'), before)
  assert.ok(f.store.sequence('session') > revision)
  turn(f.store, 'second')
  const expected = f.store.page('session')
  f.store.release('session')
  rmSync(f.path('replay.jsonl'))
  const rebuilt = new SessionStore(f.root)
  assert.deepEqual(rebuilt.page('session').messages, expected.messages)
  assert.equal(rebuilt.page('session').session.title, 'Custom title')
  assert.equal(rebuilt.page('session').messages.length, 4)
  rebuilt.release('session')
})

test('invalid authoritative metadata is reported without replacing the history', (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  turn(f.store, 'saved')
  f.store.release('session')
  const events = readFileSync(f.path('events.jsonl'))
  const replay = readFileSync(f.path('replay.jsonl'))
  writeFileSync(f.path('meta.json'), '{invalid')
  assert.throws(() => new SessionStore(f.root).get('session'), /metadata/)
  assert.deepEqual(readFileSync(f.path('events.jsonl')), events)
  assert.deepEqual(readFileSync(f.path('replay.jsonl')), replay)
})

test('a corrupted session directory is skipped by listings instead of hiding every other session', (t) => {
  const f = fixture(t)
  const errors: string[] = []
  const store = new SessionStore(f.root, { onError: (id) => errors.push(id) })
  store.create(metadata('healthy'))
  store.create(metadata('broken'))
  store.release('broken')
  writeFileSync(join(f.root, 'runtime', 'sessions', 'broken', 'meta.json'), '{corrupt')
  assert.deepEqual(store.list().map((s) => s.id), ['healthy'])
  assert.deepEqual(errors, ['broken'])
  // 损坏的会话本身仍然按原样报错，不会被当成空会话
  assert.throws(() => store.get('broken'))
  store.release('healthy')
})

test('prepare rebuilds an outdated replay in chunks that yield to the event loop and matches the synchronous result', async (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  for (let i = 0; i < 600; i++) turn(f.store, `question ${i}`)
  f.store.flushAll()
  const expected = f.store.page('session', { limit: 5 }).messages.map(messageText)
  // 模拟 replay 版本升级：检查点失效，下一次加载必须整体重建
  const meta = JSON.parse(readFileSync(f.path('meta.json'), 'utf8'))
  writeFileSync(f.path('meta.json'), JSON.stringify({ ...meta, replay_version: 0 }))
  const fresh = new SessionStore(f.root)
  let ticks = 0
  const timer = setInterval(() => ticks++, 0)
  await fresh.prepare('session')
  clearInterval(timer)
  assert.ok(ticks > 0, 'the rebuild must yield to the event loop between chunks')
  assert.deepEqual(fresh.page('session', { limit: 5 }).messages.map(messageText), expected)
  assert.equal(JSON.parse(readFileSync(f.path('meta.json'), 'utf8')).replay_version, meta.replay_version)
  // 已缓存后再次 prepare 立即返回；有效检查点的会话也不做后台重建
  await fresh.prepare('session')
  await new SessionStore(f.root).prepare('session')
  fresh.flushAll()
})

test('a synchronous load during a chunked rebuild wins and the background result is discarded', async (t) => {
  const f = fixture(t)
  f.store.create(metadata())
  for (let i = 0; i < 600; i++) turn(f.store, `question ${i}`)
  f.store.flushAll()
  const meta = JSON.parse(readFileSync(f.path('meta.json'), 'utf8'))
  writeFileSync(f.path('meta.json'), JSON.stringify({ ...meta, replay_version: 0 }))
  const fresh = new SessionStore(f.root)
  const preparing = fresh.prepare('session')
  // 分块重建让出期间，一个同步调用完整加载并追加了新事件
  await new Promise((resolve) => setImmediate(resolve))
  turn(fresh, 'appended while rebuilding')
  await preparing
  const texts = fresh.page('session', { limit: 3 }).messages.map(messageText)
  assert.equal(texts.at(-1), 'reply appended while rebuilding', 'the appended turn survives the background rebuild finishing')
  assert.equal(readFileSync(f.path('replay.jsonl'), 'utf8').includes('appended while rebuilding'), true)
  fresh.flushAll()
})

test('pinned and archived flags persist only while set, survive reloads, and put pinned sessions first in listings', (t) => {
  const f = fixture(t)
  f.store.create({ ...metadata('older'), updatedAt: '2026-09-01T00:00:00Z' })
  f.store.create({ ...metadata('newer'), updatedAt: '2026-09-02T00:00:00Z' })
  f.store.setState('older', { pinned: true })
  assert.deepEqual(f.store.list().map((s) => s.id), ['older', 'newer'], 'pinned first, then most recent')
  assert.equal(f.store.list()[0].pinned, true)
  f.store.setState('newer', { archivedAt: '2026-09-03T00:00:00Z' })
  assert.equal(f.store.list().find((s) => s.id === 'newer')?.archivedAt, '2026-09-03T00:00:00Z', 'archived sessions stay in the listing for the client to group')
  f.store.flushAll()
  const reloaded = new SessionStore(f.root)
  assert.equal(reloaded.get('older')?.pinned, true)
  assert.equal(reloaded.get('newer')?.archivedAt, '2026-09-03T00:00:00Z')
  reloaded.setState('older', { pinned: undefined })
  reloaded.setState('newer', { archivedAt: undefined })
  reloaded.flushAll()
  const olderMeta = join(f.root, 'runtime', 'sessions', 'older', 'meta.json')
  const meta = JSON.parse(readFileSync(olderMeta, 'utf8'))
  assert.equal('pinned' in meta, false, 'unset flags leave no key behind')
  assert.equal('archivedAt' in JSON.parse(readFileSync(join(f.root, 'runtime', 'sessions', 'newer', 'meta.json'), 'utf8')), false)
  // 文件里残留的 false / null 也当作未设置
  writeFileSync(olderMeta, JSON.stringify({ ...meta, pinned: false, archivedAt: null }))
  const legacy = new SessionStore(f.root)
  assert.equal(legacy.get('older')?.pinned, undefined)
  assert.equal(legacy.get('older')?.archivedAt, undefined)
  assert.deepEqual(legacy.list().map((s) => [s.id, s.pinned, s.archivedAt]), [['newer', undefined, undefined], ['older', undefined, undefined]])
})

test('a batch summary attaches to the tools it names, survives a rebuild, and never invents a message of its own', async t => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'check auth')
  event(f.store, 'tool_call', { id: 'read', name: 'Read', input: { path: '/a' } }, 'read')
  event(f.store, 'tool_result', { content: 'ok' }, 'read')
  event(f.store, 'tool_call', { id: 'grep', name: 'Grep', input: { pattern: 'session' } }, 'grep')
  event(f.store, 'tool_result', { content: 'ok' }, 'grep')
  // 批次里混进一个不属于本轮的 id：不认识就跳过，不能凭空造工具卡
  event(f.store, 'tool_use_summary', { summary: '检查了认证实现', tool_call_ids: ['read', 'grep', 'stale'] })
  // 进度快照是瞬态的，投影一概不收
  event(f.store, 'tool_progress_summary', { summary: '正在运行测试', sequence: 2, trigger: 'interval', active_tool_call_ids: ['grep'] })
  event(f.store, 'model_done', { text: 'done' })
  stop(f.store)

  const page = f.store.page('session', {})
  assert.equal(page.toolCalls.read.summary, '检查了认证实现')
  assert.equal(page.toolCalls.grep.summary, '检查了认证实现')
  assert.equal(page.toolCalls.stale, undefined)
  // 小结挂在工具记录上，不作为消息片段，也不多出一条回复
  assert.equal(page.messages.filter(m => m.role === 'assistant').length, 1)
  assert.deepEqual(page.messages.at(-1)!.parts.map(p => p.type), ['tool_call', 'tool_call', 'text'])

  // 原始事件都在 events.jsonl 里，删掉 replay 从头重建后结果必须一致
  f.store.flushAll()
  rmSync(f.path('replay.jsonl'), { force: true })
  const reopened = new SessionStore(f.root)
  await reopened.prepare('session')
  const rebuilt = reopened.page('session', {})
  assert.deepEqual(rebuilt.toolCalls.read, page.toolCalls.read)
  assert.deepEqual(rebuilt.toolCalls.grep, page.toolCalls.grep)
  reopened.flushAll()
})

test('a batch summary arriving with no turn in flight is dropped instead of starting an empty record', t => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'hello')
  event(f.store, 'model_delta', { text: 'hi' })
  stop(f.store)
  const before = f.store.page('session', {}).messages.length
  // 轮次已经结束：迟到的小结既没有工具可挂，也不该催生一条新回复
  event(f.store, 'tool_use_summary', { summary: '迟到的小结', tool_call_ids: ['gone'] })
  assert.equal(f.store.page('session', {}).messages.length, before)
})

test('an engine error becomes its own part with a normalised reason, and turn/stopped does not report it twice', async t => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'build it')
  event(f.store, 'model_delta', { text: '工作区是空的。' })
  // 用户点停止：引擎发 error 事件（Go 原文），随后 turn/stopped 用同一个字符串收尾
  event(f.store, 'error', { error: 'Post "https://api.invalid/v1": context canceled' })
  f.store.record('session', { direction: 'in', message: { jsonrpc: '2.0', method: 'turn/stopped', params: { session_id: 'session', stop_reason: 'error', error: 'Post "https://api.invalid/v1": context canceled' } } })

  const page = f.store.page('session', {})
  const parts = page.messages.at(-1)!.parts
  // 错误自成一段，不和正文并在一起
  assert.deepEqual(parts.map(p => p.type), ['text', 'error'])
  assert.deepEqual(parts.at(-1), { type: 'error', reason: 'engine_cancelled' })
  assert.equal(parts[0].type === 'text' && parts[0].text, '工作区是空的。', '正文不该被塞进 ⚠️ 文本')
  // 转录里已经有了，横幅不必再画一遍
  assert.equal(page.session.lastError, 'engine_cancelled')
  assert.equal(page.session.lastErrorInTranscript, true)

  // 重建后一致：原始事件还在 events.jsonl 里
  f.store.flushAll()
  rmSync(f.path('replay.jsonl'), { force: true })
  const reopened = new SessionStore(f.root)
  await reopened.prepare('session')
  assert.deepEqual(reopened.page('session', {}).messages.at(-1)!.parts, parts)
  reopened.flushAll()
})

test('a failure that never reached the transcript stays with the banner, and a clean finish clears the last error', t => {
  const f = fixture(t)
  f.store.create(metadata())
  startTurn(f.store, 'build it')
  // 没发过 error 事件，只有 turn/stopped 报错：转录里没有痕迹，必须留给横幅
  f.store.record('session', { direction: 'in', message: { jsonrpc: '2.0', method: 'turn/stopped', params: { session_id: 'session', stop_reason: 'error', error: 'agent loop exited without a result' } } })
  let page = f.store.page('session', {})
  assert.equal(page.session.lastError, 'engine_no_result')
  assert.equal(page.session.lastErrorInTranscript, false)
  assert.equal(page.messages.at(-1)!.parts.some(p => p.type === 'error'), false)

  // 下一轮正常收尾：上一轮的错误别挂着不走
  startTurn(f.store, 'again')
  event(f.store, 'model_delta', { text: 'ok' })
  stop(f.store)
  page = f.store.page('session', {})
  assert.equal(page.session.lastError, undefined)
  assert.equal(page.session.lastErrorInTranscript, undefined)
})
