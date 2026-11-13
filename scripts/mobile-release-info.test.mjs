import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changelogItems, inspectApk, sha256, stageMobileReleaseInfo } from './mobile-release-info.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('移动端 Markdown 转换为有序 string[]，支持续行和维护说明', () => {
  assert.deepEqual(changelogItems('### 新增\n\n- 新能力。\n  补充说明。\n\n### 修复\n\n- 修复问题。\n'), ['新能力。 补充说明。', '修复问题。'])
  assert.deepEqual(changelogItems('解决了一些已知问题。\n'), ['解决了一些已知问题。'])
  assert.deepEqual(changelogItems(''), [])
  assert.deepEqual(changelogItems(' \r\n\t\n'), [])
  for (const text of ['### 新增\n\n- \n', '### 修复', '- 条目\n  - 子项', '```\n代码\n```']) assert.throws(() => changelogItems(text))
})

test('APK 从真实工具输出取版本、ABI和证书，拒绝调试或签名校验失败', () => {
  const badging = "package: name='com.chaitin.monkeyai' versionCode='26111101' versionName='26.1111.1'\nsdkVersion:'24'\nnative-code: 'arm64-v8a'"
  const signing = `Signer #1 certificate DN: CN=正式发行\nSigner #1 certificate SHA-256 digest: ${'a'.repeat(64)}`
  const run = name => name.endsWith('aapt') ? badging : signing
  assert.equal(inspectApk('fixture.apk', { environment: {}, run }).versionCode, 26111101)
  assert.throws(() => inspectApk('fixture.apk', { environment: {}, run: name => name.endsWith('aapt') ? badging : signing.replace('正式发行', 'Android Debug') }), /正式签名/)
  assert.throws(() => inspectApk('fixture.apk', { environment: {}, run: () => { throw new Error('失败') } }), /build-tools/)
})

for (const [label, notes, expectedItems] of [
  ['有手机变化', '### 修复\n\n- 修复手机登录。\n', ['修复手机登录。']],
  ['无手机变化', '', []],
]) test(`候选从 tag 的独立移动日志生成，不读取工作区篡改文案或桌面日志：${label}`, t => {
  const root = mkdtempSync(join(tmpdir(), 'mobile-info-git-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = args => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', root, ...args], { stdio: 'pipe' })
  git(['init', '-q', '-b', 'main'])
  mkdirSync(join(root, 'release-notes/mobile'), { recursive: true })
  writeFileSync(join(root, 'release-notes/mobile/26.1110.1.md'), '解决了一些已知问题。\n')
  git(['add', '.']); git(['commit', '-qm', '前序版本']); git(['tag', 'v26.1110.1'])
  writeFileSync(join(root, 'release-notes/mobile/26.1111.1.md'), notes)
  writeFileSync(join(root, 'release-notes/26.1111.1.md'), '### 新增\n\n- 仅桌面功能。\n')
  git(['add', '.']); git(['commit', '-qm', '当前版本']); git(['tag', 'v26.1111.1'])
  writeFileSync(join(root, 'release-notes/mobile/26.1111.1.md'), '- 工作区不能替换 tag 日志。\n')
  const output = join(root, 'mobile/dist/updates/android/arm64')
  mkdirSync(output, { recursive: true })
  const bytes = Buffer.from('fixture')
  writeFileSync(join(output, 'MonkeyAI-26.1111.1-android-arm64.apk'), bytes)
  const entry = stageMobileReleaseInfo(root, 'v26.1111.1', { inspect: () => ({ applicationId: 'com.chaitin.monkeyai', version: '26.1111.1', versionCode: 26111101, minSdk: 24, abis: ['arm64-v8a'], certificateSha256: 'a'.repeat(64) }) })
  assert.deepEqual(entry.changelog.items, expectedItems)
  assert.equal(entry.previousTag, 'v26.1110.1')
  assert.equal(entry.schemaVersion, undefined)
  assert.equal(entry.changelog.fromTag, undefined)
  assert.equal(entry.changelog.toTag, undefined)
  assert.equal(entry.android.artifacts[0].sha256, sha256(bytes))
  assert.equal(entry.changelog.sha256, sha256(notes))
  assert.equal(readFileSync(join(root, 'mobile/dist/.mobile-release-info/changelog.md'), 'utf8'), notes)
  // publishedAt 取 tag 提交时间：重复构建不变，人工发布无需再记录。
  assert.equal(entry.publishedAt, new Date(git(['log', '-1', '--format=%cI', 'v26.1111.1']).toString().trim()).toISOString())
})
