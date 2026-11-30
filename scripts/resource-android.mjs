// 生成实例离线导入用的单版本清单，不标记为公网已发布。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apkMetadata, changelogItems, sha256 } from './mobile-release-info.mjs'

const source = 'mobile/dist/updates/android/arm64'
const apks = readdirSync(source).filter(name => name.endsWith('.apk'))
if (apks.length !== 1) throw new Error('资源包需要本次构建唯一的 ARM64 APK')
const name = apks[0], file = join(source, name)
const { version, versionCode, applicationId, minSdk, certificateSha256 } = apkMetadata(file)
const publishedAt = new Date().toISOString()
const output = 'mobile/dist/resource-android'
mkdirSync(join(output, 'apk'), { recursive: true })
copyFileSync(file, join(output, 'apk', name))
const notes = 'release-notes/mobile/' + version + '.md'
const android = { applicationId, versionCode, minSdk, certificateSha256, artifacts: [
  { abi: 'arm64-v8a', path: 'apk/' + name, size: statSync(file).size, sha256: sha256(readFileSync(file)) },
] }
writeFileSync(join(output, 'release-android.json'), JSON.stringify({ platform: 'android', updatedAt: publishedAt,
  latest: { version, versionCode }, versions: { [version]: { version, publishedAt, changelog: { items: existsSync(notes) ? changelogItems(readFileSync(notes, 'utf8')) : [] }, android } },
}) + '\n')
