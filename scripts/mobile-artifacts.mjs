/**
 * [INPUT]: Android release APK、Gradle 产物元数据与统一桌面版本。
 * [OUTPUT]: 版本校验后的 CI APK 和 WebDAV SHA256 清单。
 * [POS]: PR/main 移动端构建的产物归档；不读取签名材料、不上传文件。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versionCodeOf } from './version-format.mjs'
import { isMain } from './is-main.mjs'

export function stageAndroidArtifacts(project) {
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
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
  const name = `MonkeyAI-${version}-android-arm64-ci.apk`
  const file = join(output, name)
  copyFileSync(join(release, 'app-release.apk'), file)
  writeFileSync(join(project, 'mobile/dist/SHA256SUMS-android-arm64.txt'), `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`)
  return file
}

if (isMain(import.meta.url)) console.log(stageAndroidArtifacts(resolve(dirname(fileURLToPath(import.meta.url)), '..')))
