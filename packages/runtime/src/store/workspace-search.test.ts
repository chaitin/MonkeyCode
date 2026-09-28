import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, symlink, realpath } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './sessions.ts'
import { forgetWorkspaceIndex, searchWorkspace } from './workspace-search.ts'

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'monkeyai-workspace-search-'))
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
  const write = async (path: string, content = '') => {
    await mkdir(join(cwd, ...path.split('/').slice(0, -1)), { recursive: true })
    await writeFile(join(cwd, ...path.split('/')), content)
  }
  return { root, cwd, alias, store, git, write }
}

const paths = (result: { entries: { path: string }[] }) => result.entries.map((entry) => entry.path)

test('Git workspaces index tracked and untracked files but not ignored ones, and derive directories', async (t) => {
  const f = await fixture(t)
  f.git('init', '-q')
  await f.write('.gitignore', 'ignored.log\n')
  await f.write('README.md', '# readme')
  await f.write('src/app.ts')
  await f.write('src/components/Button.tsx')
  await f.write('vendor/lib.go')
  f.git('add', '.')
  f.git('commit', '-qm', 'fixture')
  await f.write('ignored.log', 'noise')
  await f.write('untracked.txt', 'new')
  await f.write('node_modules/pkg/index.js', 'bloat')
  await f.write('.monkeyai/uploads/attachment-1/1-shot.png', 'upload')
  const everything = await searchWorkspace(f.store, { sessionId: 's', query: '', limit: 200 })
  assert.equal(everything.truncated, false)
  const all = await searchWorkspace(f.store, { sessionId: 's', query: 'e', limit: 200 })
  const found = new Set(paths(all))
  assert.ok(found.has('README.md') && found.has('untracked.txt') && found.has('vendor/lib.go'), 'tracked and untracked files are indexed, including tracked vendor code')
  assert.ok(!found.has('ignored.log'), '.gitignore is respected')
  assert.ok(![...found].some((path) => path.startsWith('node_modules/') || path.startsWith('.monkeyai/')), 'untracked noise directories are dropped')
  assert.equal(all.indexed, everything.indexed)
  // 空查询：变更的文件在前，然后是顶层条目，目录在前
  assert.deepEqual(paths(everything), ['untracked.txt', 'src', 'vendor', '.gitignore', 'README.md'])
  // 目录前缀只列直接子项
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'src/' })), ['src/components', 'src/app.ts'])
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'SRC/Components/' })), ['src/components/Button.tsx'])
  // 目录不存在时按目录名模糊找
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'comp/' })), ['src/components'])
  // 模糊匹配与条数上限
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'btn' })), ['src/components/Button.tsx'])
  assert.equal(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'e', limit: 2 })).length, 2)
  // 首页变体：文件夹可以是别名路径
  assert.deepEqual(paths(await searchWorkspace(f.store, { cwd: f.alias, query: 'readme' })), ['README.md'])
  await assert.rejects(searchWorkspace(f.store, { sessionId: 'missing', query: '' }), /Session not found/)
})

test('non-Git workspaces walk directories with ignore rules, skip symlinks and stop at the file limit', async (t) => {
  const f = await fixture(t)
  await f.write('docs/guide.md')
  await f.write('build/output.js')
  await f.write('src/index.ts')
  await f.write('src/util/helpers.ts')
  await f.write('empty-dir/.keep')
  if (process.platform !== 'win32') {
    await writeFile(join(f.root, 'outside.txt'), 'outside')
    await symlink(join(f.root, 'outside.txt'), join(f.cwd, 'link.txt'))
    await symlink(f.root, join(f.cwd, 'linked-dir'))
  }
  const all = await searchWorkspace(f.store, { sessionId: 's', query: 'e', limit: 200 })
  const found = new Set(paths(all))
  assert.ok(found.has('docs/guide.md') && found.has('src/util/helpers.ts') && found.has('empty-dir/.keep'))
  assert.ok(!found.has('build/output.js'), 'default ignored directories are skipped without Git')
  assert.ok(!found.has('link.txt') && ![...found].some((path) => path.startsWith('linked-dir')), 'symlinks are not followed')
  assert.equal(all.truncated, false)
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: '' })), ['docs', 'empty-dir', 'src'])
  forgetWorkspaceIndex(f.alias)
  const limited = await searchWorkspace(f.store, { sessionId: 's', query: '', limit: 200 }, { files: 2 })
  assert.equal(limited.truncated, true)
  assert.ok(limited.indexed < all.indexed)
})

test('the index is cached per workspace until a turn ends', async (t) => {
  const f = await fixture(t)
  await f.write('first.txt')
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'txt' })), ['first.txt'])
  await f.write('second.txt')
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'txt' })), ['first.txt'], 'a fresh index is not rebuilt for every keystroke')
  forgetWorkspaceIndex(f.alias)
  assert.deepEqual(paths(await searchWorkspace(f.store, { sessionId: 's', query: 'txt' })), ['first.txt', 'second.txt'])
})
