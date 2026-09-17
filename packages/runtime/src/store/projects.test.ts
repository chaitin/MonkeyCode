import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from './projects.ts'

function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-projects-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace')
  mkdirSync(cwd)
  return { root, cwd, store: new ProjectStore(join(root, 'account-a')) }
}

test('projects persist names and canonical folders with stable IDs, isolated by account', (t) => {
  const f = fixture(t)
  const project = f.store.create({ name: '  我的项目  ', cwd: f.cwd })
  assert.equal(project.name, '我的项目')
  assert.equal(project.cwd, realpathSync(f.cwd))
  assert.ok(project.id)
  assert.deepEqual(new ProjectStore(join(f.root, 'account-a')).list(), [project])
  assert.deepEqual(new ProjectStore(join(f.root, 'account-b')).list(), [])
  const other = join(f.root, 'other')
  mkdirSync(other)
  assert.notEqual(f.store.create({ name: project.name, cwd: other }).id, project.id)
})

test('invalid or duplicate folders cannot create ambiguous projects', (t) => {
  const f = fixture(t)
  assert.throws(() => f.store.create({ name: '', cwd: f.cwd }), /project_name_invalid/)
  assert.throws(() => f.store.create({ name: 'x'.repeat(81), cwd: f.cwd }), /project_name_invalid/)
  assert.throws(() => f.store.create({ name: 'Missing', cwd: join(f.root, 'missing') }), /project_folder_invalid/)
  assert.throws(() => f.store.create({ name: 'Relative', cwd: 'relative' }), /project_folder_invalid/)
  const file = join(f.root, 'file.txt')
  writeFileSync(file, 'text')
  assert.throws(() => f.store.create({ name: 'File', cwd: file }), /project_folder_invalid/)
  f.store.create({ name: 'Existing', cwd: f.cwd })
  const alias = join(f.root, 'alias')
  symlinkSync(f.cwd, alias, 'junction')
  assert.throws(() => f.store.create({ name: 'Duplicate', cwd: alias }), /project_folder_exists/)
  assert.equal(f.store.list().length, 1)
})

test('a project remembers whether its sidebar tasks are expanded', (t) => {
  const f = fixture(t)
  const project = f.store.create({ name: 'Project', cwd: f.cwd })
  assert.equal(project.expanded, undefined, 'new projects leave the default to the client')
  assert.equal(f.store.update({ id: project.id, expanded: false }).expanded, false)
  assert.equal(new ProjectStore(join(f.root, 'account-a')).get(project.id)?.expanded, false, 'the choice survives a reload')
  const expanded = f.store.update({ id: project.id, expanded: true })
  assert.deepEqual(expanded, { ...project, expanded: true })
  assert.deepEqual(f.store.update({ id: project.id }), expanded, 'omitted fields stay unchanged')
  assert.throws(() => f.store.update({ id: 'missing', expanded: true }), /project_not_found/)
  assert.deepEqual(f.store.list(), [expanded])
})

test('moving a project reorders the stored list; null means the end and unknown ids are rejected', (t) => {
  const f = fixture(t)
  const [a, b, c] = ['a', 'b', 'c'].map((name) => {
    const dir = join(f.root, name)
    mkdirSync(dir)
    return f.store.create({ name, cwd: dir })
  })
  assert.deepEqual(f.store.list().map((p) => p.id), [c.id, b.id, a.id], 'new projects go first')
  assert.deepEqual(f.store.move({ id: a.id, beforeId: c.id }).map((p) => p.id), [a.id, c.id, b.id])
  assert.deepEqual(f.store.move({ id: c.id, beforeId: null }).map((p) => p.id), [a.id, b.id, c.id], 'null moves to the end')
  assert.deepEqual(f.store.move({ id: b.id, beforeId: b.id }).map((p) => p.id), [a.id, b.id, c.id], 'moving before itself changes nothing')
  assert.deepEqual(new ProjectStore(join(f.root, 'account-a')).list().map((p) => p.id), [a.id, b.id, c.id], 'the order survives a reload')
  assert.throws(() => f.store.move({ id: 'missing', beforeId: null }), /project_not_found/)
  assert.throws(() => f.store.move({ id: a.id, beforeId: 'missing' }), /project_not_found/)
})

test('a project can be renamed without touching its folder or identity', (t) => {
  const f = fixture(t)
  const project = f.store.create({ name: 'Project', cwd: f.cwd })
  const renamed = f.store.update({ id: project.id, name: '  Renamed  ' })
  assert.equal(renamed.name, 'Renamed', 'the name is trimmed')
  assert.equal(renamed.id, project.id)
  assert.equal(renamed.cwd, project.cwd)
  assert.equal(new ProjectStore(join(f.root, 'account-a')).get(project.id)?.name, 'Renamed', 'the new name survives a reload')
  assert.throws(() => f.store.update({ id: project.id, name: '   ' }), /project_name_invalid/)
  assert.throws(() => f.store.update({ id: project.id, name: 'x'.repeat(81) }), /project_name_invalid/)
  assert.equal(f.store.get(project.id)?.name, 'Renamed', 'a rejected rename leaves the stored name alone')
  assert.equal(f.store.update({ id: project.id, expanded: false }).name, 'Renamed', 'other updates do not reset the name')
})

test('removing a project drops only its own entry and frees the folder for a new one', (t) => {
  const f = fixture(t)
  const other = join(f.root, 'other')
  mkdirSync(other)
  const a = f.store.create({ name: 'A', cwd: f.cwd })
  const b = f.store.create({ name: 'B', cwd: other })
  assert.deepEqual(f.store.remove(a.id).map((p) => p.id), [b.id])
  assert.equal(f.store.get(a.id), undefined)
  assert.deepEqual(new ProjectStore(join(f.root, 'account-a')).list().map((p) => p.id), [b.id], 'the removal survives a reload')
  assert.throws(() => f.store.remove(a.id), /project_not_found/, 'removing twice reports the missing project')
  assert.throws(() => f.store.remove('missing'), /project_not_found/)
  const again = f.store.create({ name: 'A again', cwd: f.cwd })
  assert.notEqual(again.id, a.id, 'the folder is free again and gets a fresh identity')
})
