import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, symlink, realpath } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './sessions.ts'
import { listWorkspace, readWorkspaceFile, workspaceChanges, workspaceDiff } from './workspace-files.ts'

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'monkeyai-workspace-files-'))
  const alias = join(root, '项目 with spaces')
  await mkdir(alias)
  const cwd = await realpath(alias)
  const store = new SessionStore(root)
  store.create({ id: 's', cwd: alias, mode: 'auto', status: 'created', createdAt: '', updatedAt: '' })
  t.after(async () => {
    store.flushAll()
    await rm(root, { recursive: true, force: true })
  })
  const git = (...args: string[]) => {
    const result = spawnSync(
      'git',
      ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
  }
  return { root, cwd, alias, store, git }
}

test('files browses existing directories and unchanged files, with bounded pages and no symlink escape', async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.cwd, 'src'))
  await writeFile(join(f.cwd, 'readme.md'), '# existing file')
  const page = await listWorkspace(f.store, 's')
  assert.deepEqual(
    page.entries.map((file) => [file.name, file.kind]),
    [
      ['src', 'directory'],
      ['readme.md', 'file'],
    ],
  )
  assert.equal((await readWorkspaceFile(f.store, 's', join(f.cwd, 'readme.md'))).content, '# existing file')
  assert.equal((await readWorkspaceFile(f.store, 's', join(f.alias, 'readme.md'))).content, '# existing file')
  assert.deepEqual(f.store.get('s')!.files, [])
  await assert.rejects(readWorkspaceFile(f.store, 's', '../outside.txt'), /outside the workspace/)
  await assert.rejects(listWorkspace(f.store, 's', '', -1), /offset/)
  await writeFile(join(f.root, 'outside.txt'), 'outside')
  if (process.platform !== 'win32') {
    await symlink(join(f.root, 'outside.txt'), join(f.cwd, 'link'))
    await assert.rejects(readWorkspaceFile(f.store, 's', 'link'), /symlinks/)
    await symlink(f.root, join(f.cwd, 'outside-directory'))
    await assert.rejects(readWorkspaceFile(f.store, 's', 'outside-directory/outside.txt'), /symlinks/)
  }
  const large = join(f.cwd, 'large')
  await mkdir(large)
  await Promise.all(Array.from({ length: 503 }, (_, index) => writeFile(join(large, 'file-' + String(index).padStart(3, '0')), '')))
  const first = await listWorkspace(f.store, 's', large)
  const next = await listWorkspace(f.store, 's', large, first.nextOffset!)
  assert.equal(first.entries.length, 500)
  assert.equal(next.entries.length, 3)
  assert.equal(new Set([...first.entries, ...next.entries].map((file) => file.path)).size, 503)
})

test('Git changes include edits made outside the agent, staged deletions, renames and untracked files', async (t) => {
  const f = await fixture(t)
  f.git('init', '-q')
  await writeFile(join(f.cwd, 'edited.txt'), 'before\n')
  await writeFile(join(f.cwd, 'deleted.txt'), 'delete\n')
  await writeFile(join(f.cwd, 'old name.txt'), 'rename\n')
  f.git('add', '.')
  f.git('commit', '-qm', 'fixture')
  await writeFile(join(f.cwd, 'edited.txt'), 'after\n')
  f.git('rm', '-q', 'deleted.txt')
  f.git('mv', 'old name.txt', 'new name.txt')
  await writeFile(join(f.cwd, '新文件 #1.txt'), 'new\n')
  const changes = await workspaceChanges(f.store, 's')
  assert.equal(changes.git, true)
  assert.equal(changes.files.find((file) => file.path.endsWith('edited.txt'))?.operation, 'updated')
  assert.equal(changes.files.find((file) => file.path.endsWith('deleted.txt'))?.staged, true)
  assert.equal(changes.files.find((file) => file.path.endsWith('new name.txt'))?.previousPath, join(f.cwd, 'old name.txt'))
  assert.equal(changes.files.find((file) => file.path.endsWith('新文件 #1.txt'))?.operation, 'created')
  const diff = await workspaceDiff(f.store, 's', join(f.cwd, 'edited.txt'))
  assert.ok(diff.diff.includes('-before') && diff.diff.includes('+after'))
  assert.equal((await workspaceDiff(f.store, 's', join(f.cwd, '新文件 #1.txt'))).untracked, true)
  assert.ok((await workspaceDiff(f.store, 's', join(f.cwd, 'deleted.txt'))).diff.includes('-delete'))
  await assert.rejects(workspaceDiff(f.store, 's', join(f.root, 'private.txt')), /not part/)
})

test('non-Git workspaces can use session changes and nested workspaces do not expose sibling files', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(await workspaceChanges(f.store, 's'), { git: false, files: [] })
  f.git('init', '-q')
  await mkdir(join(f.cwd, 'nested'))
  await writeFile(join(f.cwd, 'sibling.txt'), 'outside selected folder')
  await writeFile(join(f.cwd, 'nested', 'inside.txt'), 'inside')
  f.store.create({ id: 'nested', cwd: join(f.cwd, 'nested'), mode: 'auto', status: 'created', createdAt: '', updatedAt: '' })
  const files = await workspaceChanges(f.store, 'nested')
  assert.deepEqual(
    files.files.map((file) => file.path),
    [join(f.cwd, 'nested', 'inside.txt')],
  )
})
