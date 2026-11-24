/**
 * [INPUT]: 依赖临时 origin、main 工作区、真实 Git 子模块和两份生成的模型表。
 * [OUTPUT]: 验证日志模板和发版顺序；模型表过期或 Web 检查失败时，版本、提交与 tag 保持原状。
 * [POS]: 发版准备回归；版本号、日志和 tag 的一致性由脚本保证，不靠手工。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NOTES_TEMPLATE, notesReady, prepareRelease } from './release.mjs'
import { ENGINE_MODEL_COPIES, checkPinnedEngineModels, syncEngineModels } from './engine-models.mjs'

const git = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'protocol.file.allow=always', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const at = text => new Date(`${text}T10:00:00+08:00`)

/** 一个 origin 裸仓库和它的 main 工作区，版本 26.910.4 已发布 */
function fixture(t) {
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-release-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const origin = join(temporary, 'origin.git')
  git(temporary, ['init', '-q', '--bare', '-b', 'main', origin])
  const root = join(temporary, 'work')
  git(temporary, ['clone', '-q', origin, root])
  git(root, ['checkout', '-q', '-b', 'main'])
  const engine = join(temporary, 'engine')
  mkdirSync(join(engine, 'internal/provider'), { recursive: true })
  git(engine, ['init', '-q'])
  writeFileSync(join(engine, 'go.mod'), 'module example.com/engine\n')
  writeFileSync(join(engine, 'internal/provider/models.json'), '{"model:test":{"max_output":1024}}\n')
  git(engine, ['add', '.'])
  git(engine, ['commit', '-qm', 'fixture engine'])
  git(root, ['submodule', 'add', '-q', engine, 'vendor/ohmyagent'])
  for (const copy of ENGINE_MODEL_COPIES) mkdirSync(join(root, copy, '..'), { recursive: true })
  syncEngineModels(engine, root, git(engine, ['rev-parse', 'HEAD']))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  mkdirSync(join(root, 'release-notes/mobile'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ name: '@monkeyai/desktop', version: '26.910.4' }, null, 2) + '\n')
  writeFileSync(join(root, 'release-notes/README.md'), '# 日志\n')
  writeFileSync(join(root, 'release-notes/26.910.4.md'), '### 修复\n\n- 修复登录。\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'chore: 准备 26.910.4 发布'])
  git(root, ['tag', 'v26.910.4'])
  git(root, ['push', '-q', 'origin', 'main', 'v26.910.4'])
  return { root, origin, run: t.mock.fn() }
}

test('release notes must be filled in: blank, template or an empty bullet are not ready', () => {
  assert.equal(notesReady(''), false)
  assert.equal(notesReady(NOTES_TEMPLATE), false)
  assert.equal(notesReady('### 新增\n\n- 支持导出。\n\n### 修复\n\n- \n'), false)
  assert.equal(notesReady('### 新增\n\n- 支持导出。\n'), true)
})

test('两份模型表相同但都落后于锁定引擎时，在 Web 检查、升版本和打 tag 之前只读拒绝', t => {
  const { root, origin, run } = fixture(t)
  const current = readFileSync(join(root, ENGINE_MODEL_COPIES[0]), 'utf8')
  const stale = JSON.stringify({ ...JSON.parse(current), revision: 'old' }, null, 2) + '\n'
  for (const copy of ENGINE_MODEL_COPIES) writeFileSync(join(root, copy), stale)
  git(root, ['commit', '-qam', '过期模型表'])
  git(root, ['push', '-q', 'origin', 'main'])
  const head = git(root, ['rev-parse', 'HEAD'])
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '- 桌面说明。\n')
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '')
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12'), push: true }), error => {
    for (const copy of ENGINE_MODEL_COPIES) assert.ok(error.message.includes(copy))
    assert.match(error.message, /pnpm engine/)
    return true
  })
  assert.equal(run.mock.callCount(), 0)
  assert.equal(JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'))).version, '26.910.4')
  for (const repo of [root, origin]) {
    assert.equal(git(repo, ['rev-parse', 'main']), head)
    assert.equal(git(repo, ['tag', '--list', 'v26.912.1']), '')
  }
  for (const copy of ENGINE_MODEL_COPIES) assert.equal(readFileSync(join(root, copy), 'utf8'), stale)
})

test('只读检查核对模型内容，接受 CRLF 并指出缺失的副本', t => {
  const { root } = fixture(t)
  const [protocol, runtime] = ENGINE_MODEL_COPIES.map(copy => join(root, copy))
  const current = readFileSync(protocol, 'utf8')
  const crlf = current.replaceAll('\n', '\r\n')
  writeFileSync(protocol, crlf)
  assert.equal(checkPinnedEngineModels(root), JSON.parse(current).revision)
  assert.equal(readFileSync(protocol, 'utf8'), crlf)
  writeFileSync(runtime, current.replace('1024', '2048'))
  assert.throws(() => checkPinnedEngineModels(root), /apps\/runtime\/internal\/models\/engine-models\.json/)
  rmSync(runtime)
  assert.throws(() => checkPinnedEngineModels(root), /apps\/runtime\/internal\/models\/engine-models\.json/)
  assert.equal(existsSync(runtime), false)
})

test('移动端日志结构必须在打 tag 前校验，不支持的内容不能推迟到 CI 才失败', t => {
  const { root, run } = fixture(t)
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '- 桌面说明。\n')
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '- 手机说明。\n  - 嵌套列表不支持。\n')
  const result = prepareRelease(root, { git, run, now: at('2026-09-12') })
  assert.equal(result.status, 'notes-needed')
  assert.equal(result.notes, 'release-notes/mobile/26.912.1.md')
  assert.equal(run.mock.callCount(), 0)
  assert.equal(git(root, ['tag', '--list', 'v26.912.1']), '')
})

test('没有手机变化时移动日志可为空，仍随桌面发版提交；未填写模板不能冒充完成', t => {
  const { root, run } = fixture(t)
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '- 仅桌面变化。\n')
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), NOTES_TEMPLATE)
  assert.equal(prepareRelease(root, { git, run, now: at('2026-09-12') }).status, 'notes-needed')
  assert.equal(run.mock.callCount(), 0)
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '')
  assert.equal(prepareRelease(root, { git, run, now: at('2026-09-12') }).status, 'tagged')
  assert.equal(git(root, ['show', 'v26.912.1:release-notes/mobile/26.912.1.md']), '')
  assert.equal(run.mock.callCount(), 2)
})

test('the first run creates the notes template and stops; a filled note bumps the version, commits and tags', t => {
  const { root, origin, run } = fixture(t)
  const first = prepareRelease(root, { git, run, now: at('2026-09-12') })
  assert.deepEqual(first, { status: 'notes-needed', version: '26.912.1', notes: 'release-notes/26.912.1.md', created: true })
  assert.equal(readFileSync(join(root, 'release-notes/26.912.1.md'), 'utf8'), NOTES_TEMPLATE)
  assert.equal(readFileSync(join(root, 'release-notes/mobile/26.912.1.md'), 'utf8'), NOTES_TEMPLATE)
  assert.equal(JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version, '26.910.4', '日志没写好之前不改版本')
  // 模板原样再跑一次：仍然等日志，不重复创建
  assert.deepEqual(prepareRelease(root, { git, run, now: at('2026-09-12') }), { status: 'notes-needed', version: '26.912.1', notes: 'release-notes/26.912.1.md', created: false })
  assert.equal(run.mock.callCount(), 0, '日志未完成时不启动构建')
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '### 新增\n\n- 支持一键发版。\n')
  assert.equal(prepareRelease(root, { git, run, now: at('2026-09-12') }).notes, 'release-notes/mobile/26.912.1.md')
  assert.equal(run.mock.callCount(), 0, '移动端日志未就绪也不能先改版本或运行构建')
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '### 修复\n\n- 修复手机登录。\n')
  const tagged = prepareRelease(root, { git, run, now: at('2026-09-12') })
  assert.deepEqual(run.mock.calls.map(call => call.arguments), ['test', 'build:win7'].map(script =>
    [process.execPath, ['--run', script], { cwd: join(root, 'apps/web'), stdio: 'inherit' }]))
  assert.deepEqual(tagged, { status: 'tagged', version: '26.912.1', tag: 'v26.912.1', pushed: false })
  assert.equal(JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version, '26.912.1')
  assert.equal(git(root, ['log', '-1', '--format=%s']), 'chore: 准备 26.912.1 发布')
  assert.equal(git(root, ['status', '--porcelain']), '')
  assert.equal(git(root, ['tag', '--points-at', 'HEAD']), 'v26.912.1')
  assert.equal(git(origin, ['tag', '--list', 'v26.912.1']), '', '没有 --push 就不碰远端')
  // 推送前本地已领先 origin/main，再次准备发版会被拦下，直到推上去
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-13') }), /与 origin\/main 不一致/)
  git(root, ['push', '-q', 'origin', 'main', 'v26.912.1'])
  writeFileSync(join(root, 'release-notes/26.913.1.md'), '### 修复\n\n- 修复推送。\n')
  writeFileSync(join(root, 'release-notes/mobile/26.913.1.md'), '解决了一些已知问题。\n')
  const pushed = prepareRelease(root, { git, run, now: at('2026-09-13'), push: true })
  assert.deepEqual(pushed, { status: 'tagged', version: '26.913.1', tag: 'v26.913.1', pushed: true })
  assert.equal(git(origin, ['tag', '--list', 'v26.913.1']), 'v26.913.1')
  assert.equal(git(origin, ['rev-parse', 'main']), git(root, ['rev-parse', 'HEAD']))
})

test('releases are refused off main, with unrelated changes, with an existing or higher tag, and never go backwards', t => {
  const { root, run } = fixture(t)
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '### 修复\n\n- 修复。\n')
  writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '解决了一些已知问题。\n')
  writeFileSync(join(root, 'apps/desktop/scratch.txt'), 'wip\n')
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12') }), /发版之外的改动.*scratch\.txt/)
  rmSync(join(root, 'apps/desktop/scratch.txt'))
  // 日志目录里改过但没暂存的已跟踪文件（比如目录清单）不算发版之外的改动；它在 status 里带前导空格，不能按固定偏移截路径
  writeFileSync(join(root, 'release-notes/README.md'), '# 日志\n\n已更新。\n')
  assert.equal(prepareRelease(root, { git, run, now: at('2026-09-12') }).status, 'tagged')
  assert.equal(git(root, ['status', '--porcelain']), '', '日志目录下的改动随发版提交一起进入')
  git(root, ['tag', '-d', 'v26.912.1'])
  git(root, ['reset', '-q', '--hard', 'HEAD~1'])
  writeFileSync(join(root, 'release-notes/26.912.1.md'), '### 修复\n\n- 修复。\n')
  git(root, ['tag', 'v26.912.1'])
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12') }), /v26\.912\.1 已经存在/)
  git(root, ['tag', '-d', 'v26.912.1'])
  git(root, ['tag', 'v26.1001.1'])
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12') }), /更高的版本 tag：v26\.1001\.1/)
  git(root, ['tag', '-d', 'v26.1001.1'])
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12'), argument: 'v26.910.3' }), /不高于当前版本/)
  git(root, ['checkout', '-q', '-b', 'feature'])
  assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12') }), /必须在 main 分支/)
  assert.equal(existsSync(join(root, 'apps/desktop/scratch.txt')), false)
})

for (const failed of ['test', 'build:win7']) {
  test(`Web ${failed} 失败时不修改版本、不提交、不打 tag，也不推送`, t => {
    const { root, origin } = fixture(t)
    const head = git(root, ['rev-parse', 'HEAD'])
    const file = join(root, 'apps/desktop/package.json')
    const previous = readFileSync(file, 'utf8')
    writeFileSync(join(root, 'release-notes/26.912.1.md'), '### 修复\n\n- 修复侧栏。\n')
    writeFileSync(join(root, 'release-notes/mobile/26.912.1.md'), '解决了一些已知问题。\n')
    const run = t.mock.fn((_command, args) => {
      assert.equal(readFileSync(file, 'utf8'), previous, '检查开始前版本尚未修改')
      assert.equal(git(root, ['rev-parse', 'HEAD']), head, '检查开始前没有新提交')
      if (args[1] === failed) throw new Error('fixture check failed')
    })
    assert.throws(() => prepareRelease(root, { git, run, now: at('2026-09-12'), push: true }), /Web 发布检查失败/)
    assert.equal(run.mock.callCount(), failed === 'test' ? 1 : 2)
    assert.equal(readFileSync(file, 'utf8'), previous)
    assert.equal(git(root, ['rev-parse', 'HEAD']), head)
    assert.equal(git(origin, ['rev-parse', 'main']), head)
    assert.equal(git(root, ['tag', '--list', 'v26.912.1']), '')
    assert.equal(git(origin, ['tag', '--list', 'v26.912.1']), '')
    assert.equal(git(root, ['diff', '--cached', '--name-only']), '')
  })
}
