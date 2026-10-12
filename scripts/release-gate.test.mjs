/**
 * [INPUT]: 依赖临时 git 仓库、tag 与 origin/main 引用。
 * [OUTPUT]: 验证发行门禁对脏工作区、缺 tag、更高 tag、不在主干和引擎源码覆盖的拦截。
 * [POS]: 发行门禁回归；本地出包与 CI 预检共用同一组规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertReleaseGate, newerReleaseTags, releaseGateProblems } from './release-gate.mjs'

const git = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-gate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'README.md'), 'fixture\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'init'])
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  return root
}

test('a clean, tagged commit on origin/main passes the gate', t => {
  const root = repository(t)
  git(root, ['tag', 'v26.910.4'])
  git(root, ['tag', 'v26.910.3', 'HEAD'])
  git(root, ['tag', 'not-a-release'])
  assert.deepEqual(releaseGateProblems(root, '26.910.4', { env: {} }), [])
  assertReleaseGate(root, '26.910.4', { env: {} })
})

test('uncommitted changes, untracked files and a missing tag are each reported', t => {
  const root = repository(t)
  let problems = releaseGateProblems(root, '26.910.4', { env: {} })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /HEAD 没有 v26\.910\.4 标签/)
  writeFileSync(join(root, 'scratch.txt'), 'untracked\n')
  writeFileSync(join(root, 'README.md'), 'changed\n')
  problems = releaseGateProblems(root, '26.910.4', { env: {} })
  assert.match(problems[0], /未提交的改动或未跟踪的文件，共 2 项/)
  assert.match(problems[0], /scratch\.txt/)
  assert.match(problems[0], /README\.md/)
})

test('a higher existing release tag blocks a lower release, while unrelated tags are ignored', t => {
  const root = repository(t)
  git(root, ['tag', 'v26.910.4'])
  git(root, ['tag', 'v26.911.1'])
  git(root, ['tag', 'v26.910.5'])
  git(root, ['tag', 'v1.0.0'])
  const problems = releaseGateProblems(root, '26.910.4', { env: {} })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /已存在更高的版本 tag：v26\.910\.5、v26\.911\.1/)
  assert.deepEqual(newerReleaseTags('v26.910.4', ['v26.910.4', 'v26.910.3', 'v1.0.0', 'v26.1001.1', 'v26.910.5']), ['v26.910.5', 'v26.1001.1'])
})

test('the release commit must already be on origin/main, and origin/main must exist locally', t => {
  const root = repository(t)
  writeFileSync(join(root, 'README.md'), 'ahead\n')
  git(root, ['commit', '-qam', 'ahead of origin'])
  git(root, ['tag', 'v26.910.4'])
  assert.deepEqual(releaseGateProblems(root, '26.910.4', { env: {} }), ['HEAD 不在 origin/main 上；发行版本必须来自已合入主干的提交'])
  git(root, ['update-ref', '-d', 'refs/remotes/origin/main'])
  assert.deepEqual(releaseGateProblems(root, '26.910.4', { env: {} }), ['本地没有 origin/main，请先 git fetch origin main'])
})

test('engine source overrides are refused for release builds, and the gate error lists every problem with the local-test hint', t => {
  const root = repository(t)
  const env = { MONKEYAI_OHMYAGENT_SRC: '/somewhere/else' }
  assert.deepEqual(releaseGateProblems(root, '26.910.4', { env }), [
    'HEAD 没有 v26.910.4 标签；发行包必须从打了版本 tag 的提交构建',
    '发行包不接受 MONKEYAI_OHMYAGENT_SRC 覆盖引擎源码，引擎必须来自锁定的子模块',
  ])
  assert.throws(() => assertReleaseGate(root, '26.910.4', { env }), error => /干净、打了 tag 且在 main 上/.test(error.message) && /--dir 或 --no-update/.test(error.message) && /MONKEYAI_OHMYAGENT_SRC/.test(error.message))
})

test('an injected git implementation is used for every query', () => {
  const calls = []
  const fake = (_project, args) => {
    calls.push(args.join(' '))
    if (args[0] === 'status') return ''
    if (args[0] === 'tag' && args[1] === '--points-at') return 'v26.910.4'
    if (args[0] === 'tag') return 'v26.910.4\nv26.910.3'
    return ''
  }
  assert.deepEqual(releaseGateProblems('/repo', '26.910.4', { env: {}, git: fake }), [])
  assert.deepEqual(calls, ['status --porcelain', 'tag --points-at HEAD', 'tag --list v*', 'merge-base --is-ancestor HEAD origin/main'])
})
