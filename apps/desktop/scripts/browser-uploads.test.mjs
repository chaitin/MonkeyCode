import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BrowserUploads } from '../src/main/browser/uploads.ts'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'monkeyai-browser-uploads-'))
  let now = 1000, alive = true
  const root = join(directory, 'sessions'), source = join(directory, 'report.txt')
  const uploads = new BrowserUploads(root, () => alive, () => now)
  await writeFile(source, 'original report')
  t.after(async () => { uploads.forget(); await uploads.collect(); await rm(directory, { recursive: true, force: true }) })
  const stage = (paths = [source], current = () => {}) => uploads.stage('session', 'grant', paths, current)
  return { directory, root, source, uploads, stage, expire: () => { now += 16 * 60_000 }, remove: () => { alive = false }, copy: file => join(root, 'session/uploads', file.id, file.name) }
}

test('upload handles refer to immutable copies and cannot be used by another grant or session', async t => {
  const f = await fixture(t), [file] = await f.stage()
  await writeFile(f.source, 'changed source')
  assert.equal(JSON.stringify(f.uploads.list('session', 'grant')).includes(f.directory), false)
  await assert.rejects(f.uploads.acquire('other', 'grant', [file.id]), /upload_not_granted/)
  await assert.rejects(f.uploads.acquire('session', 'other', [file.id]), /upload_not_granted/)
  const lease = await f.uploads.acquire('session', 'grant', [file.id])
  assert.equal(await readFile(lease.files[0].path, 'utf8'), 'original report')
  await lease.release()
  await writeFile(f.copy(file), 'tampered copy')
  await assert.rejects(f.uploads.acquire('session', 'grant', [file.id]), /upload_file_changed/)
})

test('expired files release their disk quota, but an in-flight upload keeps its leased copy until completion', async t => {
  const f = await fixture(t), [file] = await f.stage()
  const lease = await f.uploads.acquire('session', 'grant', [file.id])
  f.expire()
  assert.deepEqual(f.uploads.list('session', 'grant'), [])
  await f.uploads.collect()
  assert.equal(await readFile(f.copy(file), 'utf8'), 'original report')
  await assert.rejects(f.uploads.acquire('session', 'grant', [file.id]), /upload_not_granted/)
  await lease.release(); await lease.release()
  await assert.rejects(readFile(f.copy(file)), { code: 'ENOENT' })
  const [replacement] = await f.stage()
  assert.notEqual(replacement.id, file.id)
})

test('revoking a grant invalidates handles immediately and removes its copies after the last lease', async t => {
  const f = await fixture(t), [file] = await f.stage()
  const first = await f.uploads.acquire('session', 'grant', [file.id])
  const second = await f.uploads.acquire('session', 'grant', [file.id])
  f.uploads.forget('session', 'grant')
  assert.deepEqual(f.uploads.list('session', 'grant'), [])
  await first.release(); await f.uploads.collect()
  assert.equal(await readFile(f.copy(file), 'utf8'), 'original report')
  await second.release()
  await assert.rejects(readFile(f.copy(file)), { code: 'ENOENT' })
})

test('startup removes unowned upload copies without removing session history or following symlinks', async t => {
  const f = await fixture(t)
  await f.uploads.collect()
  await mkdir(join(f.root, 'old/uploads/stale'), { recursive: true })
  await writeFile(join(f.root, 'old/uploads/stale/report.txt'), 'old upload')
  await writeFile(join(f.root, 'old/operations.jsonl'), 'keep history')
  const external = join(f.directory, 'external')
  await mkdir(external); await writeFile(join(external, 'keep.txt'), 'keep')
  await symlink(external, join(f.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const restored = new BrowserUploads(f.root, () => true)
  await restored.collect()
  await assert.rejects(readdir(join(f.root, 'old/uploads')), { code: 'ENOENT' })
  assert.equal(await readFile(join(f.root, 'old/operations.jsonl'), 'utf8'), 'keep history')
  assert.equal(await readFile(join(external, 'keep.txt'), 'utf8'), 'keep')
})

test('a cancelled batch and a redirected upload directory leave no partial copies', async t => {
  const f = await fixture(t)
  let checked = 0
  await assert.rejects(f.stage([f.source], () => { if (++checked >= 5) throw new Error('revoked') }), /revoked/)
  assert.deepEqual(f.uploads.list('session', 'grant'), [])
  const external = join(f.directory, 'external')
  await mkdir(external)
  await rm(join(f.root, 'session/uploads'), { recursive: true, force: true })
  await symlink(external, join(f.root, 'session/uploads'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(f.stage(), /invalid_upload_directory/)
  assert.deepEqual(await readdir(external), [])
})
