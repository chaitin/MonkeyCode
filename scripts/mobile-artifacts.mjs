/**
 * [INPUT]: Android release APK 与 Gradle 产物元数据（--release 表示正式签名）、或 iOS 的 ipa / xcarchive 压缩包与包内版本号；
 *          统一版本来自 apps/desktop/package.json。
 * [OUTPUT]: 版本校验后的 CI 安装包（APK / IPA / archive）和 WebDAV SHA256 清单。
 * [POS]: PR/main 移动端构建的产物归档；不读取签名材料、不上传文件。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versionCodeOf } from './version-format.mjs'
import { isMain } from './is-main.mjs'

function projectVersion(project) {
  return JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8')).version
}

/**
 * 归档 Android APK。
 *
 * `signed` 表示这是 tag 上用正式密钥库签的包，文件名不带 -ci；
 * PR/main 的临时调试签名仍标 -ci，方便一眼区分能不能对外分发。
 */
export function stageAndroidArtifacts(project, { signed = false } = {}) {
  const version = projectVersion(project)
  const release = join(project, 'mobile/android/app/build/outputs/apk/release')
  const metadata = JSON.parse(readFileSync(join(release, 'output-metadata.json'), 'utf8'))
  const apk = metadata.elements?.find(element => element.outputFile === 'app-release.apk')
  if (metadata.variantName !== 'release' || apk?.versionName !== version || apk?.versionCode !== versionCodeOf(version)) {
    throw new Error('Android release 产物版本与统一版本不一致，拒绝上传旧包')
  }
  const contents = readFileSync(join(release, 'app-release.apk'))
  const output = join(project, 'mobile/dist/updates/android/arm64')
  rmSync(output, { recursive: true, force: true })
  mkdirSync(output, { recursive: true })
  const name = `MonkeyAI-${version}-android-arm64${signed ? '' : '-ci'}.apk`
  const file = join(output, name)
  copyFileSync(join(release, 'app-release.apk'), file)
  writeFileSync(join(project, 'mobile/dist/SHA256SUMS-android-arm64.txt'), `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`)
  return file
}

/**
 * 归档 iOS 产物。
 *
 * `bundleVersion` 由调用方从 archive 里的 Info.plist 读出（CFBundleShortVersionString），
 * 与统一版本不一致就拒绝上传：iOS 的版本写在 pbxproj 的 MARKETING_VERSION 里，
 * 忘记跑同步时打包不会失败，只会安静地发出一个旧版本包。
 *
 * 文件用途由扩展名区分：`.ipa` 需要签名材料，`.zip` 是本机未签名 archive 的压缩包。
 */
export function stageIosArtifacts(project, { input, bundleVersion }) {
  const version = projectVersion(project)
  if (!input) throw new Error('缺少 iOS 产物路径')
  if (!existsSync(input) || !statSync(input).isFile() || statSync(input).size === 0) {
    throw new Error(`iOS 产物不存在或为空：${input}`)
  }
  if (bundleVersion !== version) {
    throw new Error(`iOS 产物版本 ${bundleVersion ?? '(空)'} 与统一版本 ${version} 不一致，拒绝上传旧包`)
  }
  const extension = extname(input)
  if (!['.ipa', '.zip'].includes(extension)) throw new Error(`不支持的 iOS 产物格式：${basename(input)}`)
  const contents = readFileSync(input)
  const output = join(project, 'mobile/dist/updates/ios/arm64')
  rmSync(output, { recursive: true, force: true })
  mkdirSync(output, { recursive: true })
  const name = `MonkeyAI-${version}-ios-arm64-${extension === '.ipa' ? 'ci' : 'unsigned'}${extension}`
  const file = join(output, name)
  copyFileSync(input, file)
  writeFileSync(join(project, 'mobile/dist/SHA256SUMS-ios-arm64.txt'), `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`)
  return file
}

if (isMain(import.meta.url)) {
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const args = process.argv.slice(2)
  const value = flag => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }
  if (args.includes('--ios')) {
    console.log(stageIosArtifacts(project, { input: value('--ios'), bundleVersion: value('--bundle-version') }))
  } else {
    console.log(stageAndroidArtifacts(project, { signed: args.includes('--release') }))
  }
}
