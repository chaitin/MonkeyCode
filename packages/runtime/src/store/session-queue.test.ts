import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './sessions.ts'

function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-queue-store-'))
  const store = new SessionStore(root)
  store.create({ id: 's', cwd: root, mode: 'auto', status: 'created', createdAt: '2026-09-15T00:00:00Z', updatedAt: '2026-09-15T00:00:00Z' })
  t.after(() => { store.flushAll(); rmSync(root, { recursive: true, force: true }) })
  return { root, store, path: (file: string) => join(root, 'runtime/sessions/s', file) }
}

test('queues persist separately, snapshots are isolated, and recovery pauses an unconfirmed submission', t => {
  const f = fixture(t)
  assert.deepEqual(f.store.queue('s'), { paused: false, messages: [] })
  assert.equal(existsSync(f.path('queue.json')), false)
  const before = f.store.sequence('s')
  const message = { id: 'queued', text: 'unique-queued-content', attachments: [] }
  f.store.setQueue('s', { paused: false, messages: [message], dispatchingId: message.id })
  assert.ok(f.store.sequence('s') > before)
  assert.equal(readFileSync(f.path('meta.json'), 'utf8').includes(message.text), false)
  assert.equal(readFileSync(f.path('events.jsonl'), 'utf8'), '')
  assert.deepEqual(f.store.page('s').messages, [])
  const snapshot = f.store.queue('s')
  snapshot.messages[0].text = 'changed outside store'
  assert.equal(f.store.queue('s').messages[0].text, message.text)
  const reopened = new SessionStore(f.root)
  const recovered = reopened.queue('s')
  assert.equal(recovered.paused, true)
  assert.equal(recovered.dispatchingId, 'queued')
  assert.equal(recovered.messages[0].text, message.text)
  assert.equal(JSON.parse(readFileSync(f.path('queue.json'), 'utf8')).paused, true)
  reopened.release('s')
})

test('list and history ignore a corrupt queue; reading it reports the corruption without replacing it', t => {
  const f = fixture(t)
  const invalid = '{broken queue'
  writeFileSync(f.path('queue.json'), invalid)
  assert.equal(f.store.list().length, 1)
  assert.deepEqual(f.store.page('s').messages, [])
  assert.throws(() => f.store.queue('s'))
  assert.equal(readFileSync(f.path('queue.json'), 'utf8'), invalid)
})

test('a failed queue publication keeps the previous queue in memory and on disk', t => {
  const f = fixture(t)
  const previous = { paused: true, messages: [{ id: 'a', text: 'A', attachments: [] }] }
  f.store.setQueue('s', previous)
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (source: fs.PathLike, destination: fs.PathLike) => {
    if (destination === f.path('queue.json')) throw new Error('disk failure')
    return rename(source, destination)
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => f.store.setQueue('s', { paused: false, messages: [] }), /disk failure/)
    assert.deepEqual(f.store.queue('s'), previous)
    assert.deepEqual(JSON.parse(readFileSync(f.path('queue.json'), 'utf8')), previous)
  } finally { t.mock.restoreAll(); syncBuiltinESMExports() }
})

test('rejected sendMessage does not interrupt a background projection or leave a false user message', t => {
  const f = fixture(t)
  const record = (method: string, params: Record<string, unknown>) => f.store.record('s', { direction: 'in', message: { jsonrpc: '2.0', method, params: { session_id: 's', ...params } } })
  record('turn/started', { source: 'notification' })
  record('event/stream', { type: 'model_delta', data: { text: 'background' } })
  f.store.record('s', { direction: 'out', message: { jsonrpc: '2.0', id: 10, method: 'session/sendMessage', params: { session_id: 's', message: 'unaccepted input' } } })
  f.store.record('s', { direction: 'in', requestMethod: 'session/sendMessage', message: { jsonrpc: '2.0', id: 10, error: { code: -32000, message: 'Session is busy' } } })
  record('turn/stopped', { stop_reason: 'complete' })
  assert.deepEqual(f.store.page('s').messages.map(message => message.parts), [[{ type: 'text', text: 'background' }]])
  f.store.release('s')
  rmSync(f.path('replay.jsonl'))
  assert.deepEqual(new SessionStore(f.root).page('s').messages.map(message => message.parts), [[{ type: 'text', text: 'background' }]])
})

test('recovery converts accepted but unconsumed steers into explicit unconfirmed messages', t => {
  const f = fixture(t)
  f.store.setQueue('s', { paused: true, messages: [{ id: 'q', text: 'Keep this steer', attachments: [], steer: { state: 'pending', order: 12 } }] })
  const recovered = new SessionStore(f.root)
  assert.deepEqual(recovered.queue('s'), { paused: true, messages: [{ id: 'q', text: 'Keep this steer', attachments: [], steer: { state: 'unconfirmed', order: 12 } }] })
  recovered.release('s')
})
