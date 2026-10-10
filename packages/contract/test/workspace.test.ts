import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, scenario, transcript } from '../src/harness.ts'

// 工作区文件（docs/LOCAL-STORAGE.md）：列目录、读文件、模糊搜索、git 改动与 diff。
// 目录按"目录在前、名字不分大小写"排，路径是工作区相对的 POSIX 路径，越界与缺失各有稳定的拒绝方式。

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=contract', '-c', 'user.email=contract@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' })
}

test('workspace listing, reading, search, changes and diffs', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  const w = rt.workspace
  mkdirSync(join(w, 'src', 'lib'), { recursive: true })
  mkdirSync(join(w, '.hidden'), { recursive: true })
  mkdirSync(join(w, 'notes'), { recursive: true })
  writeFileSync(join(w, 'README.md'), '# 示例\n\n第一版。\n')
  writeFileSync(join(w, 'src', 'app.ts'), 'export const app = 1\n')
  writeFileSync(join(w, 'src', 'lib', 'util.ts'), 'export const util = 2\n')
  writeFileSync(join(w, 'notes', '日志.txt'), '周一：开工\n')
  writeFileSync(join(w, 'Zebra.txt'), 'z\n')
  writeFileSync(join(w, 'apple.txt'), 'a\n')
  writeFileSync(join(w, '.hidden', 'secret.txt'), 'hidden\n')
  writeFileSync(join(w, 'logo.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  symlinkSync(join(w, 'README.md'), join(w, 'README-link.md'))
  git(w, 'init', '-q')
  git(w, 'add', '-A')
  git(w, 'commit', '-q', '-m', 'first')
  // 改一个、加一个、删一个、暂存一个
  writeFileSync(join(w, 'README.md'), '# 示例\n\n第二版，多了一行。\n')
  writeFileSync(join(w, 'notes', 'todo.txt'), '待办\n')
  execFileSync('rm', [join(w, 'src', 'lib', 'util.ts')])
  writeFileSync(join(w, 'apple.txt'), 'staged\n')
  git(w, 'add', 'apple.txt')

  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  const from = wire.frames.length
  await wire.call('_monkeyai/workspace/list', { sessionId })
  await wire.call('_monkeyai/workspace/list', { sessionId, path: 'src' })
  await wire.call('_monkeyai/workspace/list', { sessionId, path: '../' })
  await wire.call('_monkeyai/workspace/list', { sessionId, path: 'nope' })
  await wire.call('_monkeyai/workspace/read', { sessionId, path: 'README.md' })
  await wire.call('_monkeyai/workspace/read', { sessionId, path: 'notes/日志.txt' })
  await wire.call('_monkeyai/workspace/read', { sessionId, path: 'logo.png' })
  await wire.call('_monkeyai/workspace/read', { sessionId, path: 'missing.txt' })
  await wire.call('_monkeyai/workspace/read', { sessionId, path: '../outside.txt' })
  await wire.call('_monkeyai/workspace/stat', { sessionId, path: 'README.md' })
  await wire.call('_monkeyai/workspace/stat', { sessionId, path: 'missing.txt' })
  await wire.call('_monkeyai/workspace/search', { sessionId, query: 'app' })
  await wire.call('_monkeyai/workspace/search', { sessionId, query: 'util', limit: 1 })
  await wire.call('_monkeyai/workspace/search', { cwd: w, query: '日志' })
  await wire.call('_monkeyai/workspace/search', { sessionId, cwd: w, query: 'x' })
  const changes = await wire.request<{ files: { path: string }[] }>('_monkeyai/workspace/changes', { sessionId })
  // diff 只认 changes 给出的那个路径（绝对路径）；相对路径和没改动的文件都拒绝
  for (const file of changes.files) await wire.call('_monkeyai/workspace/diff', { sessionId, path: file.path })
  await wire.call('_monkeyai/workspace/diff', { sessionId, path: 'README.md' })
  await wire.call('_monkeyai/workspace/diff', { sessionId, path: join(w, 'Zebra.txt') })
  expectGolden('workspace', transcript(wire, n, from))
})
