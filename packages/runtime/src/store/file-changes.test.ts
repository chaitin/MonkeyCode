import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './sessions.ts'
import { previewSessionFile } from './file-preview.ts'
import type { StoredToolCall } from '@monkeyai/protocol'
import { successfulFileChanges } from './file-changes.ts'

function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-file-changes-'))
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  const store = new SessionStore(root)
  store.create({ id: 's', cwd, mode: 'auto', status: 'created', createdAt: '', updatedAt: '' })
  t.after(() => {
    store.flushAll()
    rmSync(root, { recursive: true, force: true })
  })
  let seq = 0
  const event = (method: string, params: object, direction: 'in' | 'out' = 'in') =>
    store.record('s', { direction, message: { jsonrpc: '2.0', method, params: { session_id: 's', ...params } } })
  const start = () => event('session/sendMessage', { message: 'Update files' }, 'out')
  const stop = () => event('turn/stopped', { stop_reason: 'complete' })
  const change = (name: string, input: object, output: string, isError = false) => {
    const id = 'tool-' + ++seq
    event('event/stream', { type: 'tool_call', data: { id, name, input } })
    event('event/stream', { type: 'tool_result', tool_call_id: id, data: { content: output, is_error: isError } })
    return id
  }
  return { root, cwd, store, event, start, stop, change }
}

test('file changes remain complete across pages, restart and replay rebuilding, without storing bodies in metadata', (t) => {
  const f = fixture(t)
  f.start()
  const first = f.change('Write', { file_path: 'a.ts', content: 'private source body' }, 'Created a.ts')
  f.stop()
  const firstMessage = f.store.page('s').messages.at(-1)!
  f.start()
  f.change('Write', { file_path: './b.ts', content: 'second' }, 'Created b.ts')
  const latest = f.change('Edit', { file_path: join(f.cwd, 'a.ts'), old_string: 'first', new_string: 'second' }, 'Updated a.ts')
  f.change('Write', { file_path: 'failed.ts', content: 'never written' }, 'permission denied', true)
  f.change('Write', { file_path: 'also-failed.ts', content: 'never written' }, 'Error writing file: denied')
  f.event('event/stream', { type: 'tool_call', data: { id: 'pending', name: 'Write', input: { file_path: 'pending.ts' } } })
  f.stop()
  const page = f.store.page('s', { limit: 2 })
  assert.notEqual(page.olderCursor, null)
  assert.deepEqual(
    page.session.files?.map((file) => file.path),
    [join(f.cwd, 'a.ts'), join(f.cwd, 'b.ts')],
  )
  assert.equal(page.session.files?.[0].toolCallId, latest)
  const older = f.store.page('s', { limit: 2, cursor: page.olderCursor! })
  assert.deepEqual(older.session.files, page.session.files)
  assert.deepEqual(older.messages.at(-1)?.files, firstMessage.files)
  assert.equal(older.messages.at(-1)?.files?.[0].toolCallId, first)
  const meta = join(f.root, 'runtime', 'sessions', 's', 'meta.json')
  assert.ok(!readFileSync(meta, 'utf8').includes('private source body'))
  f.store.release('s')
  const reopened = new SessionStore(f.root)
  assert.deepEqual(reopened.page('s', { limit: 2 }).session.files, page.session.files)
  reopened.release('s')
  const events = join(f.root, 'runtime', 'sessions', 's', 'events.jsonl')
  const raw = readFileSync(events, 'utf8')
  rmSync(join(f.root, 'runtime', 'sessions', 's', 'replay.jsonl'))
  const rebuilt = new SessionStore(f.root)
  assert.deepEqual(rebuilt.page('s', { limit: 2 }).session.files, page.session.files)
  assert.equal(readFileSync(events, 'utf8'), raw)
  rebuilt.release('s')
})

test('patch operations report every changed path including moves; failed and non-writing tools stay out', () => {
  const cwd = join(tmpdir(), 'patch project')
  const tool: StoredToolCall = {
    id: 'p',
    name: 'apply_patch',
    title: '',
    kind: 'edit',
    status: 'completed',
    startedAt: 0,
    input: { patch: '*** Begin Patch\r\n*** Add File: a.ts\r\n+x\r\n*** Update File: old.ts\r\n*** Move to: new.ts\r\n*** Delete File: remove.ts\r\n*** End Patch' },
  }
  const result = successfulFileChanges(tool, cwd, 'reply')
  assert.deepEqual(
    result.map((file) => [file.path, file.operation]),
    [
      [join(cwd, 'a.ts'), 'created'],
      [join(cwd, 'old.ts'), 'deleted'],
      [join(cwd, 'new.ts'), 'created'],
      [join(cwd, 'remove.ts'), 'deleted'],
    ],
  )
  assert.deepEqual(successfulFileChanges({ ...tool, status: 'failed' }, cwd, 'reply'), [])
  assert.deepEqual(successfulFileChanges({ ...tool, name: 'Read', input: { file_path: join(cwd, 'a.ts') } }, cwd, 'reply'), [])
})

test('preview reads the current file and the requested historical change, rejecting unrelated paths', async (t) => {
  const f = fixture(t)
  const path = join(f.cwd, 'demo.html')
  f.start()
  const first = f.change('Write', { file_path: path, content: '<h1>First</h1>' }, 'Created demo.html')
  f.stop()
  const firstMessage = f.store.page('s').messages.at(-1)!.id
  f.start()
  f.change('Edit', { file_path: path, old_string: 'First', new_string: 'Current' }, 'Updated demo.html')
  f.stop()
  writeFileSync(path, '<h1>Current</h1>')
  const preview = await previewSessionFile(f.store, 's', path, first)
  assert.equal(preview.kind, 'html')
  assert.equal(preview.content, '<h1>Current</h1>')
  assert.equal(preview.tool.id, first)
  assert.equal((preview.tool.input as any).content, '<h1>First</h1>')
  f.start()
  f.event('event/stream', { type: 'tool_call', data: { id: first, name: 'Write', input: { file_path: path, content: 'Reused tool ID' } } })
  f.event('event/stream', { type: 'tool_result', tool_call_id: first, data: { content: 'Updated demo.html' } })
  f.stop()
  const historical = await previewSessionFile(f.store, 's', path, first, firstMessage)
  assert.equal((historical.tool.input as any).content, '<h1>First</h1>')
  await assert.rejects(previewSessionFile(f.store, 's', join(f.cwd, '../secret')), /not part of this session/)
  await assert.rejects(previewSessionFile(f.store, 's', path, 'not-a-tool'), /not found/)
  rmSync(path)
  const missing = await previewSessionFile(f.store, 's', path)
  assert.equal(missing.reason, 'missing')
  assert.equal(missing.tool.name, 'Write')
})

test('file previews bound reads and refuse binary files, directories, and replaced symlinks', async (t) => {
  const f = fixture(t)
  f.start()
  for (const name of ['large.txt', 'large.png', 'binary.dat', 'directory', 'link.txt', 'image.svg']) f.change('Write', { file_path: name }, 'Created ' + name)
  f.stop()
  writeFileSync(join(f.cwd, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1))
  writeFileSync(join(f.cwd, 'large.png'), Buffer.alloc(3 * 1024 * 1024))
  writeFileSync(join(f.cwd, 'binary.dat'), Buffer.from([0xff, 0x00]))
  mkdirSync(join(f.cwd, 'directory'))
  writeFileSync(join(f.cwd, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  assert.equal((await previewSessionFile(f.store, 's', join(f.cwd, 'large.txt'))).reason, 'too_large')
  assert.equal((await previewSessionFile(f.store, 's', join(f.cwd, 'large.png'))).kind, 'image')
  assert.equal((await previewSessionFile(f.store, 's', join(f.cwd, 'binary.dat'))).reason, 'binary')
  assert.equal((await previewSessionFile(f.store, 's', join(f.cwd, 'directory'))).reason, 'not_file')
  assert.match((await previewSessionFile(f.store, 's', join(f.cwd, 'image.svg'))).imageUrl!, /^data:image\/svg\+xml;base64,/)
  if (process.platform !== 'win32') {
    writeFileSync(join(f.root, 'private.txt'), 'do not preview this')
    symlinkSync(join(f.root, 'private.txt'), join(f.cwd, 'link.txt'))
    assert.equal((await previewSessionFile(f.store, 's', join(f.cwd, 'link.txt'))).reason, 'not_file')
  }
})
