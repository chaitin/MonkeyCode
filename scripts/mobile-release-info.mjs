/**
 * [INPUT]: tag 快照中的移动端 Markdown、正式 APK、Android SDK build-tools。
 * [OUTPUT]: .mobile-release-info 候选快照；不设置公开发布状态、不读取签名私钥。
 * [POS]: CI 移动端发行元数据入口；上传仍由 artifact-webdav 负责。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md 与 mobile/docs/OTA.md。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { compareVersions, isValidVersion, parseVersion, versionCodeOf } from './version-format.mjs'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** 空文件表示无移动端变更；非空文档只接受平面列表和续行，异常结构不能被悄悄丢弃。 */
export function changelogItems(markdown) {
  if (!markdown.trim()) return []
  const items = []
  let continuation = false
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) { continuation = false; continue }
    if (/^#{1,3}\s+[^#]/.test(line)) { continuation = false; continue }
    const bullet = /^[-*]\s+(.+)$/.exec(line)
    if (bullet) {
      if (!bullet[1].trim()) throw new Error('移动端日志仍有空条目')
      items.push(bullet[1].trim())
      continuation = true
    } else if (/^\s+\S/.test(line) && continuation && !/^\s+([-*]|\d+\.)\s/.test(line)) {
      items[items.length - 1] += ' ' + line.trim()
    } else if (line.trim() === '解决了一些已知问题。') {
      items.push(line.trim())
      continuation = false
    } else {
      throw new Error('移动端日志包含未填写条目或不支持的结构，请使用标题与平面列表')
    }
  }
  if (!items.length) throw new Error('移动端日志仅含标题；请填写条目，或清空文件表示没有移动端变更')
  return items
}

function tool(name, environment) {
  if (environment[`ANDROID_${name.toUpperCase()}`]) return environment[`ANDROID_${name.toUpperCase()}`]
  const sdk = environment.ANDROID_HOME || environment.ANDROID_SDK_ROOT
  const directory = sdk && join(sdk, 'build-tools')
  if (directory && existsSync(directory)) {
    const versions = readdirSync(directory).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const version of versions) {
      const file = join(directory, version, name + (process.platform === 'win32' && name === 'apksigner' ? '.bat' : process.platform === 'win32' ? '.exe' : ''))
      if (existsSync(file)) return file
    }
  }
  return name
}

export function apkMetadata(file, { environment = process.env, run = execFileSync } = {}) {
  let badging, signing
  try {
    badging = run(tool('aapt', environment), ['dump', 'badging', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    signing = run(tool('apksigner', environment), ['verify', '--verbose', '--print-certs', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch { throw new Error('无法校验 APK：请安装 Android SDK build-tools 并设置 ANDROID_HOME；确认 APK 签名有效') }
  const pkg = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(badging)
  const minSdk = /sdkVersion:'(\d+)'/.exec(badging)
  const abi = /native-code:\s*(.+)/.exec(badging)?.[1].match(/'([^']+)'/g)?.map(value => value.slice(1, -1)) ?? []
  const certificates = [...signing.matchAll(/Signer #\d+ certificate SHA-256 digest:\s*([a-f\d:]+)/gi)].map(match => match[1].replaceAll(':', '').toLowerCase())
  if (!pkg || !minSdk || !abi.length || certificates.length !== 1 || !/^[a-f\d]{64}$/.test(certificates[0])) {
    throw new Error('APK 包信息或正式签名无效，拒绝将调试包加入 OTA')
  }
  return { debug: /application-debuggable|CN=Android(?: CI)? Debug/i.test(badging + signing), applicationId: pkg[1], versionCode: Number(pkg[2]), version: pkg[3], minSdk: Number(minSdk[1]), abis: abi, certificateSha256: certificates[0] }
}

export function inspectApk(file, options) {
  const { debug, ...metadata } = apkMetadata(file, options)
  if (debug) throw new Error('APK 包信息或正式签名无效，拒绝将调试包加入 OTA')
  return metadata
}

export function stageMobileReleaseInfo(project, tag, { environment = process.env, run = execFileSync, inspect = inspectApk } = {}) {
  const parsed = parseVersion(tag)
  if (!tag.startsWith('v') || !isValidVersion(parsed)) throw new Error('需要正式 vYY.MDD.N tag')
  const version = parsed.version
  const git = args => run('git', ['-C', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = git(['rev-parse', `${tag}^{commit}`])
  if (commit !== git(['rev-parse', 'HEAD'])) throw new Error('候选版本必须从对应 tag 的源码快照生成')
  const tags = git(['tag', '--merged', tag, '--list', 'v*']).split('\n').filter(value => isValidVersion(parseVersion(value)) && compareVersions(value, tag) < 0).sort(compareVersions)
  const fromTag = tags.at(-1) ?? environment.OTA_BASELINE_TAG
  if (!fromTag) throw new Error('找不到前序 tag，请明确配置 OTA_BASELINE_TAG')
  git(['merge-base', '--is-ancestor', fromTag, tag])
  const sourceFile = `release-notes/mobile/${version}.md`
  let markdown
  try { markdown = run('git', ['-C', project, 'show', `${tag}:${sourceFile}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch { throw new Error(`tag 中缺少移动端日志：${sourceFile}`) }
  /*
    tag 提交时间即首次可用时间：由 tag 决定，重跑 CI 不变，也不需要人工维护发布时刻。
    各平台真正标注发布/撤回只体现在 OSS 的 release-<platform>.json 里。
  */
  const publishedAt = new Date(git(['log', '-1', '--format=%cI', tag])).toISOString()
  const apk = join(project, `mobile/dist/updates/android/arm64/MonkeyAI-${version}-android-arm64.apk`)
  const android = inspect(apk, { environment })
  if (android.version !== version || android.versionCode !== versionCodeOf(version) || android.applicationId !== 'com.chaitin.monkeyai' || !android.abis.includes('arm64-v8a')) throw new Error('APK 与 tag 的版本、包名或架构不一致')
  const bytes = readFileSync(apk)
  const entry = {
    version, tag, commit, previousTag: fromTag, publishedAt,
    changelog: { items: changelogItems(markdown), sourceFile, path: '.mobile-release-info/changelog.md', sha256: sha256(markdown) },
    android: { applicationId: android.applicationId, versionCode: android.versionCode, minSdk: android.minSdk, certificateSha256: android.certificateSha256,
      artifacts: [{ abi: 'arm64-v8a', path: `android/arm64/${basename(apk)}`, size: bytes.length, sha256: sha256(bytes) }] },
  }
  const directory = join(project, 'mobile/dist/.mobile-release-info')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'changelog.md'), markdown)
  writeFileSync(join(directory, 'release-entry.json'), JSON.stringify(entry, null, 2) + '\n')
  return entry
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { tag: { type: 'string' } } })
    if (!values.tag) throw new Error('用法：node scripts/mobile-release-info.mjs --tag vYY.MDD.N')
    const entry = stageMobileReleaseInfo(resolve(import.meta.dirname, '..'), values.tag)
    console.log(`移动端候选 ${entry.tag} 已生成（尚未公开发布）`)
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
