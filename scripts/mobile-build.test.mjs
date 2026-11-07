/**
 * [INPUT]: APK 归档脚本、构建工作流与临时产物夹具。
 * [OUTPUT]: 验证统一版本、校验和、触发条件、self-hosted 与凭据作用域。
 * [POS]: PR/main 构建回归，不访问真实签名材料或 WebDAV。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageAndroidArtifacts, stageIosArtifacts } from './mobile-artifacts.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load } = require('js-yaml')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-mobile-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const release = join(root, 'mobile/android/app/build/outputs/apk/release')
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  mkdirSync(release, { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1031.1' }))
  writeFileSync(join(release, 'app-release.apk'), Buffer.from([0, 1, 2, 255]))
  const metadata = { variantName: 'release', elements: [{ outputFile: 'app-release.apk', versionName: '26.1031.1', versionCode: 26103101 }] }
  const save = () => writeFileSync(join(release, 'output-metadata.json'), JSON.stringify(metadata))
  save()
  return { root, release, metadata, save }
}

test('APK 按统一版本归档并生成 SHA256，重复归档清除旧产物', t => {
  const { root } = fixture(t)
  const file = stageAndroidArtifacts(root)
  assert.equal(file, join(root, 'mobile/dist/updates/android/arm64/MonkeyAI-26.1031.1-android-arm64-ci.apk'))
  const bytes = readFileSync(file)
  assert.deepEqual(bytes, Buffer.from([0, 1, 2, 255]))
  assert.equal(readFileSync(join(root, 'mobile/dist/SHA256SUMS-android-arm64.txt'), 'utf8'), `${createHash('sha256').update(bytes).digest('hex')}  MonkeyAI-26.1031.1-android-arm64-ci.apk\n`)
  writeFileSync(join(root, 'mobile/dist/updates/android/arm64/old.apk'), 'old')
  stageAndroidArtifacts(root)
  assert.throws(() => readFileSync(join(root, 'mobile/dist/updates/android/arm64/old.apk')), /ENOENT/)
})

test('IPA 与未签名 archive 按统一版本归档，版本不一致时拒绝上传', t => {
  const { root } = fixture(t)
  const input = join(root, 'export/MonkeyAI.ipa')
  mkdirSync(join(root, 'export'), { recursive: true })
  writeFileSync(input, Buffer.from([7, 8, 9]))
  const file = stageIosArtifacts(root, { input, bundleVersion: '26.1031.1' })
  assert.equal(file, join(root, 'mobile/dist/updates/ios/arm64/MonkeyAI-26.1031.1-ios-arm64-ci.ipa'))
  assert.equal(readFileSync(join(root, 'mobile/dist/SHA256SUMS-ios-arm64.txt'), 'utf8'), `${createHash('sha256').update(Buffer.from([7, 8, 9])).digest('hex')}  MonkeyAI-26.1031.1-ios-arm64-ci.ipa\n`)

  const archive = join(root, 'MonkeyAI.xcarchive.zip')
  writeFileSync(archive, Buffer.from([1, 2]))
  const unsigned = stageIosArtifacts(root, { input: archive, bundleVersion: '26.1031.1' })
  assert.equal(unsigned, join(root, 'mobile/dist/updates/ios/arm64/MonkeyAI-26.1031.1-ios-arm64-unsigned.zip'))

  assert.throws(() => stageIosArtifacts(root, { input, bundleVersion: '26.1030.1' }), /拒绝上传旧包/)
  assert.throws(() => stageIosArtifacts(root, { input, bundleVersion: undefined }), /拒绝上传旧包/)
  assert.throws(() => stageIosArtifacts(root, { input: join(root, 'missing.ipa'), bundleVersion: '26.1031.1' }), /不存在或为空/)
  assert.throws(() => stageIosArtifacts(root, { input: join(root, 'apps/desktop/package.json'), bundleVersion: '26.1031.1' }), /不支持的 iOS 产物格式/)
})

test('APK 拒绝旧版本、错误 variant、错误文件及缺失元数据', t => {
  const { root, release, metadata, save } = fixture(t)
  for (const [key, value] of [['versionName', '26.1030.1'], ['versionCode', 26103001], ['outputFile', '../other.apk']]) {
    const previous = metadata.elements[0][key]
    metadata.elements[0][key] = value
    save()
    assert.throws(() => stageAndroidArtifacts(root), /拒绝上传旧包/)
    metadata.elements[0][key] = previous
  }
  metadata.variantName = 'debug'
  save()
  assert.throws(() => stageAndroidArtifacts(root), /拒绝上传旧包/)
  rmSync(join(release, 'output-metadata.json'))
  assert.throws(() => stageAndroidArtifacts(root), /ENOENT/)
})

test('工作流仅 PR/main、自托管构建，fork 不执行，上传凭据不传给构建步骤', () => {
  const source = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  const workflow = load(source)
  assert.deepEqual(Object.keys(workflow.on).sort(), ['pull_request', 'push'])
  assert.deepEqual(workflow.on.push.branches, ['main'])
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.deepEqual(Object.keys(workflow.jobs).sort(), ['android', 'ios', 'ohos'])
  // 只有 iOS 跑在 macOS runner 上，其余是 Linux。
  const runners = { android: ['self-hosted', 'linux', 'x64'], ios: ['self-hosted', 'macOS', 'ARM64'], ohos: ['self-hosted', 'linux', 'x64'] }
  for (const [platform, job] of Object.entries(workflow.jobs)) {
    assert.deepEqual(job['runs-on'], runners[platform])
    assert.match(job.if, /head.repo.full_name == github.repository/)
    assert.ok(!JSON.stringify({ ...workflow.env, ...job.env }).includes('ARTIFACTS_WEBDAV'))
    const uploads = job.steps.filter(step => step.env?.ARTIFACTS_WEBDAV)
    assert.equal(uploads.length, 1)
    assert.match(uploads[0].run, new RegExp(`--os ${platform} --arch arm64`))
    assert.match(uploads[0].run, /webdavConfiguration\(\)/)
    assert.match(uploads[0].env.ARTIFACTS_WEBDAV_PREFIX, /builds\/.*pr-.*github.run_id.*github.run_attempt/)
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/)
      if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false)
    }
  }
  const android = workflow.jobs.android
  const build = android.steps.find(step => step.run?.includes('./gradlew'))
  assert.equal(build.env.APP_BUILD_MODE, 'prod')
  assert.equal(build.env.APP_VERSION, '${{ steps.version.outputs.version }}')
  assert.match(build.run, /assembleRelease.*arm64-v8a/)
  assert.match(build.run, /android.injected.signing.store.file/)
  const cleanup = android.steps.find(step => step.name === '清理临时签名')
  assert.equal(cleanup.if, '${{ always() }}')
  assert.equal(cleanup.run, 'rm -f -- "$RUNNER_TEMP/$ANDROID_CI_KEYSTORE"')
  const ios = workflow.jobs.ios
  const signing = ios.steps.find(step => step.id === 'signing')
  assert.match(signing.run, /IOS_CERT_P12_BASE64/)
  assert.match(signing.run, /::warning::/)
  const archive = ios.steps.find(step => step.name === '构建 Release archive')
  assert.match(archive.run, /generic\/platform=iOS/)
  assert.match(archive.run, /CODE_SIGNING_ALLOWED=NO/)
  assert.equal(ios.steps.find(step => step.name === '导出 IPA').if, "${{ steps.signing.outputs.mode == 'signed' }}")
  const stage = ios.steps.find(step => step.name === '归档 iOS 产物并生成校验和')
  assert.match(stage.run, /mobile-artifacts\.mjs --ios/)
  assert.match(stage.run, /ditto -c -k/)
  assert.equal(ios.steps.find(step => step.name === '清理签名材料').if, '${{ always() }}')
  const ohos = workflow.jobs.ohos
  assert.match(ohos.container.image, /ohos-hap-builder/)
  assert.ok(ohos.steps.some(step => step.run === 'node scripts/package-ohos.mjs --skip-gate --unsigned'))
  assert.doesNotMatch(source, /secrets\.OHOS_(?:CERT|PROFILE|KEYSTORE|KEY_PASSWORD)/)
})
