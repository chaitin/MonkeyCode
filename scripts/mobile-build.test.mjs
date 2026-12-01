/**
 * [INPUT]: APK 归档脚本、构建工作流与临时产物夹具。
 * [OUTPUT]: 验证统一版本、校验和、触发条件、平台 profile 留档、self-hosted 与凭据作用域。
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

test('每个构建 job 在 checkout 后、依赖安装前启用上海交大镜像', () => {
  for (const name of ['build', 'runtime', 'ci']) {
    const workflow = load(readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8'))
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (name === 'ci' && id === 'check') continue // 仅汇总其他 job 的结果
      if (name === 'build' && ['resource-package', 'runtime'].includes(id)) continue // 仅收包，或由 runtime.yml 自己检查
      const env = { ...workflow.env, ...job.env }
      if (name === 'build') {
        // build.yml 允许手动覆盖镜像；push/tag 没有 inputs，走 || 后面的默认值。
        assert.match(env.RUSTUP_DIST_SERVER, /inputs\.rustup-mirror \|\| 'https:\/\/mirror\.sjtu\.edu\.cn\/rust-static'/)
        assert.match(env.RUSTUP_UPDATE_ROOT, /inputs\.rustup-mirror.*mirror\.sjtu\.edu\.cn\/rust-static\/rustup/)
      } else {
        assert.equal(env.RUSTUP_DIST_SERVER, 'https://mirror.sjtu.edu.cn/rust-static')
        assert.equal(env.RUSTUP_UPDATE_ROOT, env.RUSTUP_DIST_SERVER + '/rustup')
      }
      const checkout = job.steps.findIndex(step => step.uses?.startsWith('actions/checkout@'))
      assert.ok(checkout >= 0)
      assert.equal(job.steps[checkout + 1]?.run, 'bash .github/scripts/setup-cargo-mirror.sh', name + '/' + id)
    }
  }
})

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

test('正式签名的 APK 归档不带 -ci 后缀', t => {
  const { root } = fixture(t)
  const file = stageAndroidArtifacts(root, { signed: true })
  assert.equal(file, join(root, 'mobile/dist/updates/android/arm64/MonkeyAI-26.1031.1-android-arm64.apk'))
  assert.match(readFileSync(join(root, 'mobile/dist/SHA256SUMS-android-arm64.txt'), 'utf8'), /MonkeyAI-26\.1031\.1-android-arm64\.apk$/m)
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

test('工作流仅 main/tag 与手动触发、自托管构建，签名凭据只在 tag 构建注入', () => {
  const source = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  const workflow = load(source)
  // PR 不再自动跑这条流水线，只保留 main 推送、tag 与手动触发。
  assert.deepEqual(Object.keys(workflow.on).sort(), ['push', 'workflow_dispatch'])
  assert.equal(workflow.on.pull_request, undefined, 'PR 触发已移除')
  assert.deepEqual(workflow.on.push.branches, ['main'])
  assert.deepEqual(workflow.on.push.tags, ['v*'])
  // 鸿蒙最重，默认不构建：只能手动触发并显式勾选。
  const dispatchInputs = workflow.on.workflow_dispatch.inputs
  assert.deepEqual(Object.keys(dispatchInputs), ['build-ohos', 'npm-registry', 'rustup-mirror', 'cargo-registry', 'build-job-id', 'oem-profile-url', 'oem-snapshot-origin', 'oem-callback-url', 'oem-profile'])
  assert.equal(dispatchInputs['build-ohos'].default, false)
  // 镜像默认值保持现状；手动触发时才覆盖，push/tag 走 workflow env 的兜底。
  assert.equal(dispatchInputs['npm-registry'].default, 'https://mirrors.cloud.tencent.com/npm/')
  assert.equal(dispatchInputs['rustup-mirror'].default, 'https://mirror.sjtu.edu.cn/rust-static')
  assert.equal(dispatchInputs['cargo-registry'].default, 'sparse+https://mirror.nyist.edu.cn/crates.io-index/')
  assert.equal(workflow.on.workflow_dispatch.inputs['build-ohos'].default, false)
  // OEM profile 留空即现网品牌，默认必须是空串而不是某个 profile 名。
  assert.equal(workflow.on.workflow_dispatch.inputs['oem-profile'].default, '')
  // desktop 的 linux 目标跑在阿里云的 ubuntu-ci-runner 里；凭据由 runner 的 docker login 提供。
  // packages: read 仍留着，其他步骤还要从 GHCR 取产物。
  assert.deepEqual(workflow.permissions, { contents: 'read', packages: 'read' })
  assert.deepEqual(Object.keys(workflow.jobs).sort(), ['android', 'desktop', 'desktop-mac-arm64', 'desktop-mac-x64', 'ios', 'oem-profile', 'ohos', 'resource-package', 'runtime'])
  // 手机端 job 只有 iOS 跑在 macOS runner 上，其余是 Linux；桌面端三个 job 都由 matrix 决定。
  const runners = { android: ['self-hosted', 'linux', 'x64'], ios: ['self-hosted', 'macOS', 'ARM64'], ohos: ['self-hosted', 'linux', 'x64'], 'oem-profile': ['self-hosted', 'linux', 'x64'], desktop: '${{ matrix.os }}', 'desktop-mac-arm64': '${{ matrix.os }}', 'desktop-mac-x64': '${{ matrix.os }}' }
  for (const [platform, job] of Object.entries(workflow.jobs)) {
    if (platform === 'runtime') {
      assert.equal(job.uses, './.github/workflows/runtime.yml')
      continue
    }
    if (platform === 'resource-package') {
      assert.deepEqual(job.needs.slice().sort(), Object.keys(workflow.jobs).filter(k => k !== platform).sort())
      assert.deepEqual(job['runs-on'], ['self-hosted', 'linux', 'x64'])
      assert.match(job.if, /!cancelled()/)
      assert.match(job.if, /'failure'/)
      assert.equal(job.steps.at(-1).run, 'node scripts/upload-resource-oss.mjs')
      assert.deepEqual(job.steps.at(-1).env, {
        ARTIFACTS_OSSURL_API: '${{ secrets.ARTIFACTS_OSSURL_API }}',
        ARTIFACTS_WEBDAV_INSECURE: "${{ secrets.ARTIFACTS_WEBDAV_INSECURE || vars.ARTIFACTS_WEBDAV_INSECURE || '1' }}",
        OEM_CALLBACK_URL: '${{ inputs.oem-callback-url }}',
      })
      continue
    }
    assert.deepEqual(job['runs-on'], runners[platform], `${platform} 的构建机器不符合预期`)
    if (platform === 'ohos') {
      // 鸿蒙改成手动开关：main/tag 一律跳过，不按分支判断。
      assert.match(job.if, /workflow_dispatch/)
      assert.match(job.if, /inputs\.build-ohos/)
      assert.doesNotMatch(job.if, /head\.repo\.full_name/)
    } else {
      // 没有 PR 触发也就没有 fork 代码来源，job 不再是持久 runner 上的外部代码。
      assert.doesNotMatch(job.if ?? '', /pull_request/)
    }
    assert.ok(!JSON.stringify({ ...workflow.env, ...job.env }).includes('ARTIFACTS_WEBDAV'))
    const uploads = job.steps.filter(step => step.env?.ARTIFACTS_WEBDAV)
    assert.equal(uploads.length, 1)
    assert.match(uploads[0].run, /webdavConfiguration\(\)/)
    // 同一分支 / tag 只保留一份最新产物，重跑直接覆盖，不再按 run 分目录。
    assert.doesNotMatch(uploads[0].env.ARTIFACTS_WEBDAV_PREFIX, /github\.run_id|github\.run_attempt/)
    // 非 tag 时前缀留空，交给 artifact-webdav.mjs 按 GITHUB_REF_NAME 推导：
    // main → builds/main/，手动指定其他分支（含跑某个 PR）→ builds/manual/<slug>/。
    // 不能写死 builds/main，否则手动跑 PR 分支会覆盖 main 的产物。
    // OEM 构建落到 builds/oem/<profile>/，避免覆盖现网品牌的 main 与 release 产物。
    if (platform === 'oem-profile') {
      // profile 与各端产物同前缀，不再按平台/架构分目录。
      assert.match(uploads[0].run, /--oem-profile "\$MONKEYAI_OEM_PROFILE"/)
      assert.equal(uploads[0].env.ARTIFACTS_WEBDAV_PREFIX, "${{ format('builds/oem/{0}/{1}', inputs.oem-profile, inputs.build-job-id) }}")
    } else {
      // 桌面端（desktop 与两个 macOS job）的平台与架构来自 matrix。
      const osPattern = platform.startsWith('desktop')
        ? /--os \$\{\{ matrix\.platform \}\} --arch \$\{\{ matrix\.arch \}\}/
        : new RegExp(`--os ${platform} --arch arm64`)
      assert.match(uploads[0].run, osPattern)
      assert.equal(uploads[0].env.ARTIFACTS_WEBDAV_PREFIX, "${{ inputs.build-job-id && format('builds/oem/{0}/{1}', inputs.oem-profile, inputs.build-job-id) || inputs.oem-profile != '' && format('builds/oem/{0}', inputs.oem-profile) || ((github.ref_type == 'tag' && !inputs.oem-profile-url) && 'release' || '') }}")
    }
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/)
      if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false)
    }
  }
  const android = workflow.jobs.android
  // profile 留档只在平台派发时运行：平台输入缺一不可，人工手动触发不会误跑。
  const oemProfile = workflow.jobs['oem-profile']
  assert.match(oemProfile.if, /github\.event_name == 'workflow_dispatch'/)
  for (const input of ['build-job-id', 'oem-profile-url', 'oem-snapshot-origin', 'oem-profile']) {
    assert.match(oemProfile.if, new RegExp(`inputs\\.${input} != ''`), input + ' 应作为运行条件')
  }
  const profileSnapshot = oemProfile.steps.find(step => step.name === '下载并校验定制方案快照')
  assert.equal(profileSnapshot.env.OEM_JOB_ID, '${{ inputs.build-job-id }}')
  assert.match(profileSnapshot.run, /install-oem-snapshot\.py/)
  // 与 ci.yml 的 Linux job 同一个镜像：SDK 与 Gradle 缓存在宿主机持久目录，挂进容器复用。
  assert.equal(android.container.image, 'chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeyai/ubuntu-ci-runner:latest')
  assert.equal(android.container.options, '--init')
  assert.deepEqual(android.container.volumes, ['/opt/android-sdk:/opt/android-sdk', '/opt/monkeyai-ci-cache:/ci-cache'])
  // 容器每次重建，SDK 与 Gradle 缓存必须在挂载点上，否则释放包与依赖每次重下。
  assert.equal(android.env.ANDROID_HOME, '/opt/android-sdk')
  assert.equal(android.env.ANDROID_SDK_ROOT, '/opt/android-sdk')
  assert.equal(android.env.GRADLE_USER_HOME, '/ci-cache/gradle')
  // 宿主机目录不存在时 Docker 会建一个 root 所有的空目录，容器用户写不进去：要先用 sudo 建好。
  const sdkDir = android.steps.find(step => step.name === '准备 Android 构建目录')
  for (const dir of ['/opt/android-sdk', '/ci-cache/gradle']) assert.match(sdkDir.run, new RegExp(dir.replace(/[/\\]/g, '\\$&')))
  assert.match(sdkDir.run, /for dir in \/opt\/android-sdk \/ci-cache\/gradle/)
  assert.match(sdkDir.run, /sudo -n install -d -m 0775 "\$dir"/)
  assert.match(sdkDir.run, /sudo -n chown -R "\$\(id -u\):\$\(id -g\)" "\$dir"/)
  // 目录必须在 checkout 与 setup-android 之前建好：容器里 checkout 之后就轮不到这一步了。
  assert.ok(android.steps.indexOf(sdkDir) < android.steps.findIndex(step => step.uses?.startsWith('actions/checkout@')), '构建目录要在 checkout 之前准备好')
  assert.ok(android.steps.indexOf(sdkDir) < android.steps.findIndex(step => step.uses?.startsWith('android-actions/setup-android@')), 'SDK 挂载目录应在安装前准备好')
  // 预热步骤也会调 ./gradlew，按 assembleRelease 认真正的构建步骤。
  const build = android.steps.find(step => step.run?.includes('assembleRelease') && step.env?.APP_BUILD_MODE)
  assert.equal(build.env.APP_BUILD_MODE, 'prod')
  assert.equal(build.env.APP_VERSION, '${{ steps.version.outputs.version }}')
  assert.equal(build.env.APP_RELEASE_URL, "${{ vars.APP_RELEASE_URL || '' }}")
  assert.equal(build.env.APP_OTA_REQUIRED, "${{ (github.ref_type == 'tag' && !inputs.oem-profile-url) && '1' || '' }}")
  assert.equal(workflow.env.APP_RELEASE_URL, undefined)
  assert.match(build.run, /assembleRelease.*arm64-v8a/)
  assert.match(build.run, /android.injected.signing.store.file/)

  // RN 0.84 固定 jvmToolchain(17)：CI 必须装 17，并禁止 Gradle 自动下载 JDK。
  assert.ok(!android.steps.some(step => step.uses?.startsWith('actions/setup-java@') || step.id === 'jdk'))
  const gradleProperties = readFileSync(new URL('../mobile/android/gradle.properties', import.meta.url), 'utf8')
  assert.match(gradleProperties, /^org\.gradle\.java\.installations\.auto-download=false$/m)

  // Gradle 发行包走镜像并写死官方 sha256：直连 services.gradle.org 会下到截断的 zip。
  const wrapper = readFileSync(new URL('../mobile/android/gradle/wrapper/gradle-wrapper.properties', import.meta.url), 'utf8')
  assert.match(wrapper, /^distributionUrl=https\\:\/\/mirrors\.huaweicloud\.com\/gradle\/gradle-9\.0\.0-bin\.zip$/m)
  assert.match(wrapper, /^distributionSha256Sum=[a-f0-9]{64}$/m)
  const gradleTimeout = Number(/^networkTimeout=(\d+)$/m.exec(wrapper)?.[1])
  assert.ok(gradleTimeout >= 30000, `Gradle 发行包的 networkTimeout 太短：${gradleTimeout}`)
  // 下载失败只清缓存重试，构建失败不重试。
  const warmup = android.steps.find(step => step.name === '预热 Gradle 发行包')
  assert.ok(android.steps.indexOf(warmup) < android.steps.indexOf(build), '预热步骤应在构建之前')
  assert.match(warmup.run, /for attempt in 1 2 3/)
  assert.match(warmup.run, /rm -rf "\$GRADLE_USER_HOME\/wrapper\/dists\/gradle-9\.0\.0-bin"/)
  assert.match(warmup.run, /::error::Gradle 发行包连续 3 次下载失败/)
  const cleanup = android.steps.find(step => step.name === '清理临时签名')
  assert.equal(cleanup.if, '${{ always() }}')
  assert.match(cleanup.run, /rm -f -- "\$RUNNER_TEMP\/\$ANDROID_CI_KEYSTORE" "\$RUNNER_TEMP\/monkeyai-release\.keystore"/)
  // Android 与鸿蒙、iOS 同口径：只有 tag 构建读取正式密钥库，PR/main 退回临时调试签名。
  const androidSigning = android.steps.find(step => step.id === 'signing')
  assert.match(androidSigning.run, /github\.ref_type.*= tag/)
  for (const value of Object.values(androidSigning.env)) assert.match(value, /github\.ref_type == 'tag'/)
  assert.match(androidSigning.run, /keytool -genkeypair/)
  assert.match(androidSigning.run, /::warning::/)
  assert.match(build.run, /ANDROID_SIGNING_STORE_FILE/)
  const ios = workflow.jobs.ios
  // checkout 会清掉 Pods；RN 的预编译 framework 要在 checkout 前后挪进挪出持久目录。
  const stash = ios.steps.find(step => step.name === '暂存 RN 预编译产物')
  const restore = ios.steps.find(step => step.name === '恢复 RN 预编译产物')
  const checkoutStep = ios.steps.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.ok(ios.steps.indexOf(stash) < ios.steps.indexOf(checkoutStep), '暂存要在 checkout 之前')
  assert.ok(ios.steps.indexOf(restore) > ios.steps.indexOf(checkoutStep), '恢复要在 checkout 之后')
  for (const step of [stash, restore]) {
    assert.match(step.run, /ReactNativeCore-artifacts/)
    assert.match(step.run, /ReactNativeDependencies-artifacts/)
    assert.match(step.run, /\$HOME\/\.cache\/monkeyai-rn-artifacts/)
  }
  // 系统 Ruby 2.6 装不了 Gemfile.lock 要求的 bundler 4.0.23，必须先换一份 Ruby。
  // RN 的 prebuilt framework 走国内 Maven 镜像，不然 95 MB 跨境要几分钟。
  const pods = ios.steps.find(step => step.name === '安装 Pods')
  assert.equal(pods.env.ENTERPRISE_REPOSITORY, 'https://repo.huaweicloud.com/repository/maven')
  assert.match(pods.run, /bundle config set --global mirror\.https:\/\/rubygems\.org https:\/\/mirrors\.tuna\.tsinghua\.edu\.cn\/rubygems\//)
  const ruby = ios.steps.find(step => step.uses?.startsWith('ruby/setup-ruby@'))
  assert.match(ruby.uses, /@[a-f0-9]{40}$/)
  assert.equal(ruby.with['ruby-version'], '3.3')
  assert.equal(ruby.with.bundler, '4.0.23')
  assert.ok(ios.steps.indexOf(ruby) < ios.steps.findIndex(step => step.name === '安装 Pods'), 'Ruby 要在安装 Pods 之前就位')
  // 预编译 Ruby 把 /Users/runner/hostedtoolcache 写死进二进制，不认 RUNNER_TOOL_CACHE；
  // 目录由运维在 runner 上一次性建好，CI 只检查可写，不跑 sudo。
  const rubyCache = ios.steps.find(step => step.name === '检查 setup-ruby 的安装目录')
  assert.ok(ios.steps.indexOf(rubyCache) < ios.steps.indexOf(ruby), '目录要先于 setup-ruby 准备好')
  assert.match(rubyCache.run, /\/Users\/runner\/hostedtoolcache/)
  assert.match(rubyCache.run, /\[ ! -w "\$cache" \]/)
  assert.match(rubyCache.run, /::error::/)
  assert.doesNotMatch(rubyCache.run, /^\s*sudo /m, 'CI 里不执行 sudo，只在报错里提示命令')
  assert.equal(ruby.env?.RUNNER_TOOL_CACHE, undefined, 'setup-ruby 不认 RUNNER_TOOL_CACHE，别再设')
  const signing = ios.steps.find(step => step.id === 'signing')
  assert.match(signing.run, /IOS_CERT_P12_BASE64/)
  assert.match(signing.run, /::warning::/)
  const archive = ios.steps.find(step => step.name === '构建 Release archive')
  assert.equal(archive.env.APP_RELEASE_URL, "${{ vars.APP_RELEASE_URL || '' }}")
  assert.equal(archive.env.APP_OTA_REQUIRED, "${{ (github.ref_type == 'tag' && !inputs.oem-profile-url) && '1' || '' }}")
  assert.match(archive.run, /generic\/platform=iOS/)
  assert.match(archive.run, /CODE_SIGNING_ALLOWED=NO/)
  assert.equal(ios.steps.find(step => step.name === '导出 IPA').if, "${{ steps.signing.outputs.mode == 'signed' }}")
  const stage = ios.steps.find(step => step.name === '归档 iOS 产物并生成校验和')
  const verifyIos = ios.steps.find(step => step.name === '校验包内版本')
  assert.match(verifyIos.run, /CFBundleVersion/)
  assert.match(verifyIos.run, /versionCodeOf/)
  assert.match(verifyIos.run, /"\$built_code" != "\$expected_code"/)
  assert.match(stage.run, /mobile-artifacts\.mjs --ios/)
  assert.match(stage.run, /ditto -c -k/)
  assert.equal(ios.steps.find(step => step.name === '清理签名材料').if, '${{ always() }}')
  const ohos = workflow.jobs.ohos
  // 鸿蒙只等待 Windows/Linux 桌面矩阵和 Android，不等待 mac runner。
  assert.deepEqual(ohos.needs, ['desktop', 'android'])
  // 桌面端失败不阻塞鸿蒙出包：只拦取消，不再汇总 failure。
  assert.match(ohos.if, /!contains\(needs\.\*\.result, 'cancelled'\)/)
  assert.doesNotMatch(ohos.if, /'failure'/)
  assert.match(ohos.container.image, /ohos-hap-builder/)
  // --unsigned 只在判定为未签名时传，否则由 package-ohos 自己按凭据签名。
  const ohosBuild = ohos.steps.find(step => step.name === '构建桌面和手机 HAP 及双端 APP')
  assert.equal(ohosBuild.env.APP_RELEASE_URL, "${{ vars.APP_RELEASE_URL || '' }}")
  assert.equal(ohosBuild.env.APP_OTA_REQUIRED, "${{ (github.ref_type == 'tag' && !inputs.oem-profile-url) && '1' || '' }}")
  const releaseWorkflow = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8'))
  const releaseOhos = releaseWorkflow.jobs.ohos
  // 备用工作流不跟随 tag；鸿蒙只在手动启动且显式勾选时构建。
  assert.equal(releaseWorkflow.on.push, undefined, 'desktop.yml 不再跟随 tag 自动触发')
  assert.deepEqual(Object.keys(releaseWorkflow.on), ['workflow_dispatch'])
  const gate = releaseWorkflow.on.workflow_dispatch.inputs['run-ohos']
  assert.equal(gate.type, 'boolean')
  assert.equal(gate.default, false)
  assert.equal(releaseOhos.if, '${{ inputs.run-ohos }}', '备用鸿蒙 job 只在显式勾选时执行')
  const releaseOhosBuild = releaseOhos.steps.find(step => step.name === 'Package HAP and APP')
  assert.equal(releaseOhosBuild.env.APP_RELEASE_URL, ohosBuild.env.APP_RELEASE_URL)
  assert.equal(releaseOhosBuild.env.APP_OTA_REQUIRED, "${{ github.ref_type == 'tag' && '1' || '' }}")
  assert.match(ohosBuild.run, /package-ohos\.mjs --skip-gate \$\{\{ steps\.signing\.outputs\.unsigned == 'true' && '--unsigned' \|\| '' \}\}/)
  // 鸿蒙凭据只在 tag 构建读取：PR/main 的判定步骤把 unsigned 写死。
  const ohosSigning = ohos.steps.find(step => step.id === 'signing')
  assert.match(ohosSigning.run, /github\.ref_type.*!= "tag"/)
  for (const value of Object.values(ohosSigning.env)) assert.match(value, /github\.ref_type == 'tag'/)
  for (const [key, value] of Object.entries(ohosBuild.env)) if (key.startsWith('OHOS_')) assert.match(value, /steps\.signing\.outputs\.unsigned != 'true'/)

  // iOS 同理：非 tag 直接判未签名，不读 secret。
  const iosSigning = workflow.jobs.ios.steps.find(step => step.id === 'signing')
  assert.match(iosSigning.run, /github\.ref_type.*!= "tag"/)
  for (const value of Object.values(iosSigning.env)) assert.match(value, /github\.ref_type == 'tag'/)

  // desktop job 搬的是 desktop.yml 的构建段落：Windows 与 Linux 四目标（含 Linux arm64 交叉），
  // 不带类型检查、单测、冒烟与验收工具包；macOS 两个目标拆成独立 job，用 needs 严格串行。
  const desktop = workflow.jobs.desktop
  assert.deepEqual(desktop.strategy.matrix.include.map(entry => entry.artifact), ['win-x64', 'win7-x64', 'linux-x64', 'linux-arm64'])
  const macArm64 = workflow.jobs['desktop-mac-arm64']
  const macX64 = workflow.jobs['desktop-mac-x64']
  assert.deepEqual(macArm64.strategy.matrix.include, [{ os: ['self-hosted', 'macOS', 'ARM64'], target: '--mac --arm64', platform: 'mac', artifact: 'mac-arm64', flavor: 'modern', arch: 'arm64' }])
  assert.deepEqual(macX64.strategy.matrix.include, [{ os: ['self-hosted', 'macOS', 'ARM64'], target: '--mac --x64', platform: 'mac', artifact: 'mac-x64', flavor: 'modern', arch: 'x64' }])
  // 严格串行：x64 依赖 arm64；arm64 不依赖任何桌面 job，Windows / Linux 照旧与它并行。
  assert.equal(macX64.needs, 'desktop-mac-arm64')
  assert.equal(macArm64.needs, undefined)
  // Linux arm64 与 linux-x64 共用 x64 runner，靠交叉编译出包：不额外申请 arm64 主机。
  const linuxArm64 = desktop.strategy.matrix.include.find(entry => entry.artifact === 'linux-arm64')
  assert.deepEqual(linuxArm64, { os: ['self-hosted', 'linux', 'x64'], target: '--linux --arm64', platform: 'linux', artifact: 'linux-arm64', arch: 'arm64' })
  const win7 = desktop.strategy.matrix.include.find(entry => entry.artifact === 'win7-x64')
  assert.deepEqual(win7, { os: ['self-hosted', 'windows', 'x64'], target: '--win7', platform: 'win', artifact: 'win7-x64', flavor: 'win7', arch: 'x64' })
  const desktopBuild = desktop.steps.find(step => step.name === '构建安装包')
  // tag 走 package-ci（公证密钥落盘、发行环境校验、发行门禁）；PR/main 走带占位更新地址的未签名测试包。
  assert.match(desktopBuild.run, /package-ci\.mjs \$\{\{ matrix\.target \}\}/)
  assert.match(desktopBuild.run, /package\.mjs \$\{\{ matrix\.target \}\} --unsigned --no-update/)
  assert.match(desktopBuild.run, /github\.ref_type.*= tag/)
  for (const [key, value] of Object.entries(desktopBuild.env)) {
    if (key === 'MONKEYAI_CLIENT_UPDATE_BASE_URL') {
      assert.equal(value, "${{ inputs.oem-profile == '' && (secrets.MONKEYAI_UPDATE_BASE_URL || vars.MONKEYAI_UPDATE_BASE_URL) || '' }}")
      continue // 随客户端公开的更新目录，不是签名凭据。
    }
    if (value.includes('secrets.')) assert.match(value, /github\.ref_type == 'tag'/)
  }
  // Win7 的构建前奏只有 MSVC 激活：验收工具包与 Electron 22 冒烟留在 desktop.yml，不搬。
  const msvc = desktop.steps.find(step => step.name === '激活 Win7 原生 MSVC')
  assert.equal(msvc.if, "matrix.flavor == 'win7'")
  assert.equal(msvc.shell, 'pwsh')
  assert.match(msvc.run, /activate-msvc\.ps1/)
  const desktopSigning = desktop.steps.find(step => step.id === 'signing')
  assert.match(desktopSigning.run, /github\.ref_type.*!= "tag"/)
  // Win7 不参与缺凭据降级：tag 上缺签名平台直接失败。
  assert.match(desktopSigning.run, /matrix\.flavor.*= "win7".*WIN_SIGN_SERVER/)
  assert.match(desktopSigning.run, /::error::/)
  for (const value of Object.values(desktopSigning.env)) assert.match(value, /github\.ref_type == 'tag'/)
  const desktopUpload = desktop.steps.find(step => step.env?.ARTIFACTS_WEBDAV)
  assert.match(desktopUpload.run, /matrix\.flavor == 'win7' && '--win7'/)
  // electron 走华为云镜像：直连 GitHub release 会中途断流，@electron/get 报 ReadError。
  assert.match(desktop.env.ELECTRON_MIRROR, /^https:\/\/mirrors\.huaweicloud\.com\/electron\/$/)
  // electron-builder 的辅助二进制（nsis、winCodeSign 等）也走同一站点，否则仍要从 GitHub release 拉。
  assert.match(desktop.env.ELECTRON_BUILDER_BINARIES_MIRROR, /^https:\/\/mirrors\.huaweicloud\.com\/electron-builder-binaries\/$/)
  // rustup 使用上海交大工具链镜像，Cargo 使用南阳理工稀疏索引。
  // 每个 job 都可能装 Rust（桌面 office 预览服务、Win7 的 ripgrep 与 xwin、鸿蒙 vectorizer），
  // 所以放在 workflow 级 env，而不是只配 desktop 的 job 级 env。
  assert.match(workflow.env.RUSTUP_DIST_SERVER, /inputs\.rustup-mirror \|\| 'https:\/\/mirror\.sjtu\.edu\.cn\/rust-static'/)
  assert.match(workflow.env.RUSTUP_UPDATE_ROOT, /inputs\.rustup-mirror.*mirror\.sjtu\.edu\.cn\/rust-static\/rustup/)
  assert.match(workflow.env.NPM_CONFIG_REGISTRY, /inputs\.npm-registry \|\| 'https:\/\/mirrors\.cloud\.tencent\.com\/npm\/'/)
  assert.match(workflow.env.PNPM_CONFIG_REGISTRY, /inputs\.npm-registry \|\| 'https:\/\/mirrors\.cloud\.tencent\.com\/npm\/'/)
  assert.match(workflow.env.CI_CARGO_REGISTRY, /inputs\.cargo-registry \|\| 'sparse\+https:\/\/mirror\.nyist\.edu\.cn\/crates\.io-index\/'/)
  assert.equal(desktop.env.RUSTUP_DIST_SERVER, undefined, 'job 级不再重复配置')
  const rustStep = desktop.steps.find(step => step.name === '安装固定的 Rust 工具链')
  // Linux arm64 交叉要在这个固定工具链上装 aarch64 目标：装在 stable 上的对固定版本不可见。
  assert.match(rustStep.run, /linux-arm64.*aarch64-unknown-linux-gnu/s)
  assert.match(rustStep.run, /rustup target add aarch64-unknown-linux-gnu --toolchain "\$channel"/)
  // linux 在容器里，家目录不持久：两处 electron 下载缓存放到 workspace 上一级。
  const electronCache = desktop.steps.find(step => step.name === '准备 electron 下载缓存')
  assert.equal(electronCache.if, "matrix.platform == 'linux'")
  assert.match(electronCache.run, /dirname "\$GITHUB_WORKSPACE"/)
  assert.match(electronCache.run, /electron_config_cache=\$cache\/electron/)
  assert.match(electronCache.run, /ELECTRON_BUILDER_CACHE=\$cache\/electron-builder/)
  for (const step of desktop.steps) {
    assert.doesNotMatch(step.run ?? '', /(^|\s)pnpm (typecheck|lint|test)/, `desktop job 不该带测试步骤：${step.name}`)
    assert.doesNotMatch(step.name ?? '', /smoke|冒烟/i)
  }

  // 相同目标已经并进 build.yml，desktop.yml 的 build job 临时停用，避免重复构建。
  assert.equal(releaseWorkflow.jobs.build.if, '${{ false }}', '备用桌面构建应保持停用')
})

test('每个会跑 oem:apply 的 job 都先装了根依赖', () => {
  const source = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  const workflow = load(source)
  // oem.mjs 顶层 import sharp、并从 apps/desktop 解析 js-yaml；
  // 手机 job 只装 mobile 依赖时会直接 Cannot find module（上一次 CI 就是这么挂的）。
  const needsRootDeps = ['android', 'ios', 'ohos', 'desktop', 'desktop-mac-arm64', 'desktop-mac-x64']
  for (const name of needsRootDeps) {
    const job = workflow.jobs[name]
    assert.ok(job, name + ' 应存在')
    const install = job.steps.findIndex(step => {
      const run = step.run ?? ''
      // ohos 的根安装和 mobile 安装写在同一段 run 里，按行判断而不是整段匹配。
      return run.split('\n').some(line => /^\s*pnpm(@[\d.]+)? install --frozen-lockfile\s*$/.test(line))
    })
    assert.ok(install >= 0, name + ' 必须安装根依赖（oem.mjs 需要 sharp 与 js-yaml）')
    const apply = job.steps.findIndex(step => (step.run ?? '').includes('oem.mjs apply') || (step.run ?? '').includes('package.mjs'))
    if (apply >= 0) assert.ok(install < apply, name + ' 的根依赖安装必须在 OEM 注入之前')
  }
})

test('没有 prepare job：OEM 校验由各端自己做，不依赖跨 job 产出', () => {
  const source = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  const workflow = load(source)
  // GitHub 上 skipped job 会连带 skip 下游，而 OEM 构建只在手动触发时才有 profile；
  // 曾经用 prepare 集中校验，结果它的 outputs 与 artifact 都没有消费者，白跑一轮。
  assert.equal(workflow.jobs.prepare, undefined, 'prepare 不应存在')
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.ok(!(job.needs ?? []).includes('prepare'), name + ' 不应依赖 prepare')
  }
  // 各端仍然各自校验一次：profile 有问题时在注入那一步就失败，而不是等打包到一半。
  const appliers = Object.entries(workflow.jobs).filter(([, job]) =>
    (job.steps ?? []).some(step => (step.run ?? '').includes('oem.mjs apply') || (step.run ?? '').includes('package.mjs')))
  assert.ok(appliers.length >= 4, '桌面三端 + 手机三端应各自处理 OEM，实际：' + appliers.map(([n]) => n).join(', '))
})

test('鸿蒙 OEM 素材先于原生注入和 Web 编译，手机注入先于可能改写源码的步骤', () => {
  const { jobs } = load(readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8'))
  const before = (steps, first, second) => {
    const a = steps.findIndex(s => s.name === first), b = steps.findIndex(s => s.name === second)
    assert.ok(a >= 0 && b > a, first + ' 应先于 ' + second)
  }
  before(jobs.ohos.steps, '准备鸿蒙 Web 品牌素材', '注入 OEM 品牌')
  before(jobs.ohos.steps, '注入 OEM 品牌', '构建浏览器扩展及 Web')
  before(jobs.android.steps, '注入 OEM 品牌', '同步统一版本')
  before(jobs.ios.steps, '注入 OEM 品牌', '安装 Pods')
})
