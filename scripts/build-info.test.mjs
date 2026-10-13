/**
 * [INPUT]: 依赖构建信息模块、临时 asar 产物与注入的 git 替身。
 * [OUTPUT]: 验证构建信息的字段、写入位置、ASAR 完成写入后的读回以及与本次构建的比对。
 * [POS]: 产物溯源回归；拷错产物或版本不符在这里失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { finished } from 'node:stream/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILD_INFO_FILE, buildInfoProblems, collectBuildInfo, readPackagedBuildInfo, writeBuildInfo } from './build-info.mjs'
import { pinnedGoToolchain, pinnedRustChannel } from './toolchains.mjs'

const project = fileURLToPath(new URL('..', import.meta.url))
const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { createPackageWithOptions } = load('@electron/asar')

const fakeGit = ({ dirty = false, tags = ['v26.910.4'] } = {}) => (_project, args) => {
  if (args[0] === 'rev-parse') return 'a'.repeat(40)
  if (args[0] === 'tag') return tags.join('\n')
  if (args[0] === 'status') return dirty ? ' M README.md' : ''
  throw new Error(`unexpected git ${args.join(' ')}`)
}

test('build info records the commit, tag, builder, target and pinned toolchains', () => {
  const target = { os: 'mac', arch: 'arm64' }
  const now = new Date('2026-10-12T04:00:00Z')
  const local = collectBuildInfo({ project, target, version: '26.910.4', release: true, env: {}, git: fakeGit(), now })
  assert.equal(local.version, '26.910.4')
  assert.equal(local.commit, 'a'.repeat(40))
  assert.equal(local.tag, 'v26.910.4')
  assert.equal(local.dirty, false)
  assert.equal(local.release, true)
  assert.equal(local.builder, 'local')
  assert.equal(local.workflowRun, undefined)
  assert.deepEqual(local.target, target)
  assert.equal(local.toolchains.go, pinnedGoToolchain(project))
  assert.equal(local.toolchains.rust, pinnedRustChannel(project))
  assert.equal(local.toolchains.node, process.version)
  assert.match(local.toolchains.electron, /^\d+\.\d+\.\d+/)
  assert.match(local.toolchains.electronBuilder, /^\d+\.\d+\.\d+/)
  assert.equal(local.builtAt, now.toISOString())
  const ci = collectBuildInfo({ project, target, version: '26.910.4', release: true, env: { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '42', GITHUB_REPOSITORY: 'chaitin/MonkeyAI' }, git: fakeGit({ dirty: true, tags: ['v26.910.3'] }), now })
  assert.equal(ci.builder, 'github-actions')
  assert.equal(ci.workflowRun, 'https://github.com/chaitin/MonkeyAI/actions/runs/42')
  assert.equal(ci.tag, 'v26.910.3', '没有与版本一致的 tag 时记下 HEAD 上的第一个')
  assert.equal(ci.dirty, true)
  const untagged = collectBuildInfo({ project, target, version: '26.910.4', release: false, env: {}, git: fakeGit({ tags: [] }), now })
  assert.equal(untagged.tag, null)
})

test('build info is written under out/ for the asar, read back from app.asar, and compared with the current build', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-build-info-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const target = { os: 'linux', arch: 'x64' }
  const info = collectBuildInfo({ project, target, version: '26.910.4', release: false, env: {}, git: fakeGit() })
  const file = writeBuildInfo(root, info)
  assert.equal(file, join(root, 'apps/desktop', BUILD_INFO_FILE))
  assert.ok(existsSync(file))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), info)
  // 模拟 electron-builder 把 apps/desktop 打成 app.asar
  const source = join(root, 'apps/desktop')
  writeFileSync(join(source, 'package.json'), '{}')
  mkdirSync(join(source, 'out/main'), { recursive: true })
  writeFileSync(join(source, 'out/main/index.js'), '')
  const resources = join(root, 'Resources')
  mkdirSync(resources)
  // asar 3 返回已调用 end() 的流，但此时文件句柄尚未关闭。
  const output = await createPackageWithOptions(source, join(resources, 'app.asar'), {})
  await finished(output)
  assert.equal(output.closed, true)
  const packaged = readPackagedBuildInfo(resources)
  assert.deepEqual(packaged, info)
  assert.deepEqual(buildInfoProblems(packaged, info), [])
  assert.deepEqual(buildInfoProblems({ ...packaged, commit: 'b'.repeat(40), target: { os: 'win', arch: 'x64' } }, info), [
    `build-info 的 commit 是 ${'b'.repeat(40)}，期望 ${'a'.repeat(40)}`,
    'build-info 的目标是 win-x64，期望 linux-x64',
  ])
  assert.deepEqual(buildInfoProblems(undefined, info), ['build-info 的 version 是 undefined，期望 26.910.4', `build-info 的 commit 是 undefined，期望 ${'a'.repeat(40)}`, 'build-info 的目标是 undefined-undefined，期望 linux-x64'])
})
