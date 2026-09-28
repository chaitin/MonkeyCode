import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, symlink, realpath, access, utimes } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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

for (const driver of ['clean', 'process']) {
  test(`reading status and diffs never invokes configured ${driver} filters`, async t => {
    const f = await fixture(t)
    f.git('init', '-q')
    await writeFile(join(f.cwd, '.gitattributes'), '*.txt filter=Fixture.Driver\n')
    const file = join(f.cwd, 'example.txt')
    await writeFile(file, 'alpha\n')
    f.git('add', '.')
    f.git('commit', '-qm', 'fixture')
    const marker = join(f.cwd, 'FILTER_EXECUTED')
    f.git('config', `filter.Fixture.Driver.${driver}`, 'echo unexpected > FILTER_EXECUTED')
    f.git('config', 'filter.Fixture.Driver.required', 'true')
    await writeFile(file, 'bravo\n')
    await utimes(file, new Date(), new Date(Date.now() + 2000))
    const changes = await workspaceChanges(f.store, 's')
    assert.equal(changes.files.find(change => change.path === file)?.operation, 'updated')
    await assert.rejects(access(marker), { code: 'ENOENT' })
    const diff = await workspaceDiff(f.store, 's', file)
    assert.ok(diff.diff.includes('-alpha') && diff.diff.includes('+bravo'))
    await assert.rejects(access(marker), { code: 'ENOENT' })
  })
}

test('filters from included configuration are disabled without rewriting the repository config', async t => {
  const f = await fixture(t)
  f.git('init', '-q')
  await writeFile(join(f.cwd, '.gitattributes'), '*.txt filter=Included\n')
  const file = join(f.cwd, 'example.txt')
  await writeFile(file, 'alpha\n')
  f.git('add', '.')
  f.git('commit', '-qm', 'fixture')
  const included = join(f.root, 'filters.config')
  f.git('config', '--file', included, 'filter.Included.clean', 'echo unexpected > FILTER_EXECUTED')
  f.git('config', '--file', included, 'filter.Included.required', 'true')
  f.git('config', 'include.path', included)
  await writeFile(file, 'bravo\n')
  await utimes(file, new Date(), new Date(Date.now() + 2000))
  assert.ok((await workspaceDiff(f.store, 's', file)).diff.includes('+bravo'))
  await assert.rejects(access(join(f.cwd, 'FILTER_EXECUTED')), { code: 'ENOENT' })
  const original = spawnSync('git', ['-C', f.cwd, 'config', '--get', 'filter.Included.clean'], { encoding: 'utf8' })
  assert.equal(original.stdout.trim(), 'echo unexpected > FILTER_EXECUTED')
})

test('viewing a parent repository does not execute filters from a nested submodule', async t => {
  const f = await fixture(t)
  f.git('init', '-q')
  const sub = join(f.cwd, 'sub')
  await mkdir(sub)
  f.git('-C', sub, 'init', '-q')
  await writeFile(join(sub, '.gitattributes'), '*.txt filter=Nested\n')
  const file = join(sub, 'example.txt')
  await writeFile(file, 'alpha\n')
  f.git('-C', sub, 'add', '.')
  f.git('-C', sub, 'commit', '-qm', 'fixture')
  f.git('add', 'sub')
  f.git('commit', '-qm', 'parent')
  f.git('-C', sub, 'config', 'filter.Nested.clean', 'echo unexpected > FILTER_EXECUTED')
  await writeFile(file, 'bravo\n')
  await utimes(file, new Date(), new Date(Date.now() + 2000))
  await workspaceChanges(f.store, 's')
  await assert.rejects(access(join(sub, 'FILTER_EXECUTED')), { code: 'ENOENT' })
})

test('workspace reads accept file URIs for uploaded images, return data URLs, and allow images up to 12MB', async (t) => {
  const f = await fixture(t)
  const uploads = join(f.cwd, '.monkeyai', 'uploads', 'attachment-ab12')
  await mkdir(uploads, { recursive: true })
  await writeFile(join(uploads, '1-shot.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(3 * 1024 * 1024)]))
  const viaUri = await readWorkspaceFile(f.store, 's', pathToFileURL(join(uploads, '1-shot.png')).href)
  assert.equal(viaUri.kind, 'image', 'a sent attachment referenced by its file URI is readable')
  assert.ok(viaUri.kind === 'image' && viaUri.imageUrl?.startsWith('data:image/png;base64,'))
  assert.equal((await readWorkspaceFile(f.store, 's', '.monkeyai/uploads/attachment-ab12/1-shot.png')).kind, 'image', 'queued attachments use workspace-relative paths')
  await writeFile(join(f.cwd, 'big.txt'), Buffer.alloc(3 * 1024 * 1024, 97))
  assert.deepEqual(await readWorkspaceFile(f.store, 's', 'big.txt'), { path: join(f.cwd, 'big.txt'), kind: 'unavailable', reason: 'too_large' }, 'text keeps the 2MB cap')
  await writeFile(join(uploads, 'huge.png'), Buffer.alloc(13 * 1024 * 1024))
  assert.equal((await readWorkspaceFile(f.store, 's', '.monkeyai/uploads/attachment-ab12/huge.png')).kind, 'unavailable', 'images beyond 12MB are not sent over')
  await assert.rejects(readWorkspaceFile(f.store, 's', pathToFileURL(join(f.root, 'elsewhere.png')).href), /outside the workspace/, 'file URIs never escape the workspace')
})
