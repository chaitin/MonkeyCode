/**
 * [INPUT]: WebDAV tag 候选、阿里云 OSS 环境变量、显式的平台发布操作。
 * [OUTPUT]: WebDAV 完整发布状态、OSS APK/平台快照；OSS 不保存独立版本 JSON。
 * [POS]: 人工移动端分发入口，不构建、不签名、不自动操作 App Store。
 * [PROTOCOL]: 见 mobile/docs/OTA.md；所有写命令共用分发根发布锁。
 */
import { createHash } from 'node:crypto'
import { createWriteStream, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform, Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { webdavConfiguration } from './artifact-webdav.mjs'
import { changelogItems, inspectApk, sha256 } from './mobile-release-info.mjs'
import { createOssStore, ossConfiguration, safeRelativePath } from './mobile-oss.mjs'
import { createWebdavPublicationStore } from './mobile-webdav-state.mjs'
import { compareVersions, isValidVersion, parseVersion, versionCodeOf } from './version-format.mjs'

const PLATFORMS = ['android', 'ios', 'harmonyos']
const serialize = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const parse = object => JSON.parse(object.bytes.toString('utf8'))
const validVersion = value => isValidVersion(parseVersion(value)) && !value.startsWith('v')
export function platformList(text = '') {
  const values = text ? text.split(',') : []
  if (values.some(value => !PLATFORMS.includes(value)) || new Set(values).size !== values.length) throw new Error('平台只允许去重的 android,ios,harmonyos')
  return values
}
function itemsValid(items) {
  if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || !item.trim() || item.length > 4000)) throw new Error('changelog.items 必须是字符串数组；无移动端变更可为空数组，但条目不能是空白或超过 4000 字符')
  return items.map(item => item.trim())
}
function storeUrl(base, path) { return new URL(safeRelativePath(path), base).href }
function officialStore(url) {
  try { const value = new URL(url); return value.protocol === 'https:' && value.hostname === 'apps.apple.com' && !value.username && !value.password && /\/id\d+/.test(value.pathname) } catch { return false }
}
function validateInfo(info, version) {
  if (!info || info.version !== version || !validVersion(version) || info.tag !== `v${version}` || !/^[a-f\d]{40,64}$/.test(info.commit ?? '')) throw new Error('候选版本身份不合法')
  itemsValid(info.changelog?.items)
  if (info.android) {
    if (info.android.applicationId !== 'com.chaitin.monkeyai' || info.android.versionCode !== versionCodeOf(version) || !Number.isSafeInteger(info.android.minSdk) || info.android.minSdk < 1 || !/^[a-f\d]{64}$/.test(info.android.certificateSha256 ?? '')) throw new Error('Android 候选元数据不完整')
    if (!Array.isArray(info.android.artifacts) || !info.android.artifacts.length) throw new Error('缺少 APK 产物')
    for (const artifact of info.android.artifacts) {
      safeRelativePath(artifact.path)
      if (artifact.abi !== 'arm64-v8a' || !Number.isSafeInteger(artifact.size) || artifact.size < 1 || artifact.size > 1024 ** 3 || !/^[a-f\d]{64}$/.test(artifact.sha256 ?? '')) throw new Error('APK 路径、架构、大小或摘要无效')
    }
  }
  // 兼容读取已归档旧详情，但所有新写入均移除废弃字段和内部候选链指针。
  const result = structuredClone(info)
  delete result.schemaVersion
  delete result.revision
  delete result.previousTag
  delete result.changelog.fromTag
  delete result.changelog.toTag
  return result
}
function validateCandidate(value, version) {
  const info = validateInfo(value, version)
  // 旧 WebDAV tag 快照不可改写；仅在输入端兼容其旧来源字段，不写回公开协议。
  const previousTag = value.previousTag ?? value.changelog?.fromTag
  if (typeof previousTag !== 'string' || !previousTag.startsWith('v') || !isValidVersion(parseVersion(previousTag)) || compareVersions(previousTag, info.tag) >= 0) throw new Error('候选前序 tag 无效')
  if (value.changelog.toTag !== undefined && value.changelog.toTag !== info.tag) throw new Error('候选目标 tag 无效')
  return { info, previousTag }
}
function checkPlatform(info, platform) {
  if (platform === 'android' && info.android?.artifacts?.length) return
  if (platform === 'ios' && officialStore(info.ios?.appStoreUrl) && info.ios?.bundleId) return
  if (platform === 'harmonyos' && /^https:\/\//.test(info.harmonyos?.downloadUrl ?? '')) return
  throw new Error(`${platform} 下载元数据未就绪，不能标注公开发布`)
}
function validatePublishedInfo(value, version) {
  const info = validateInfo(value, version)
  if (!Array.isArray(info.platforms) || info.platforms.some(platform => !PLATFORMS.includes(platform)) || new Set(info.platforms).size !== info.platforms.length ||
      (info.publishedAt !== null && (typeof info.publishedAt !== 'string' || !Number.isFinite(Date.parse(info.publishedAt)))) ||
      (info.platforms.length && !info.publishedAt)) throw new Error('版本发布状态无效；旧分发数据需先迁移到 WebDAV 发布状态')
  for (const platform of info.platforms) checkPlatform(info, platform)
  return info
}
function getInfo(archive, version) {
  const source = archive.versions[version]
  if (!source) throw new Error(`WebDAV 缺少版本详情 ${version}，请先 sync`)
  const info = validatePublishedInfo(source, version)
  return { info, etag: `"${sha256(serialize(info))}"` }
}
async function readState(source) {
  const saved = await source.load()
  if (!saved) return { updatedAt: null, versions: {}, etag: null, missing: true }
  const { state, etag } = saved
  if (!state || !state.versions || typeof state.versions !== 'object' || Array.isArray(state.versions) || typeof state.updatedAt !== 'string' || !Number.isFinite(Date.parse(state.updatedAt))) throw new Error('WebDAV 完整发布状态无效，不覆盖数据')
  const versions = Object.fromEntries(Object.entries(state.versions).map(([version, info]) => [version, validatePublishedInfo(info, version)]))
  return { updatedAt: state.updatedAt, versions, etag, missing: false }
}
async function readArchive(store, source) {
  const archive = await readState(source)
  for (const platform of PLATFORMS) {
    const object = await store.get(`release-${platform}.json`)
    if (!object) continue
    const release = parse(object)
    const time = release?.updatedAt
    if (!Number.isFinite(Date.parse(time))) throw new Error('OSS 入口时间无效，不覆盖远端数据')
    if (archive.missing && (release.latest || Object.keys(release.versions ?? {}).length)) throw new Error('WebDAV 发布状态缺失，禁止覆盖已有 OSS 发布；请先迁移完整历史和平台状态')
    if (!archive.updatedAt || Date.parse(time) > Date.parse(archive.updatedAt)) archive.updatedAt = time
  }
  return archive
}
/** 所有平台共用：跳版日志归入下一发布版，合并后再截取最近五次平台发布。 */
export function platformRelease(archive, platform, updatedAt) {
  if (!PLATFORMS.includes(platform)) throw new Error('未知发布平台')
  const releases = []
  let items = []
  // 必须遍历完整归档：五版窗口外的上一平台发布版也决定日志区间边界。
  for (const version of Object.keys(archive).sort(compareVersions)) {
    const source = archive[version]
    for (const item of source.changelog.items) items.push(item)
    if (!source.platforms.includes(platform)) continue
    const { platforms: _platforms, ...info } = source
    releases.push([version, { ...info, changelog: { ...info.changelog, items } }])
    items = []
  }
  // 没有后续平台发布版的日志继续留在私有归档，不倒灌进已发布版本。
  const included = releases.slice(-5).reverse()
  for (const [version] of included) checkPlatform(archive[version], platform)
  const target = included[0]?.[0]
  return {
    platform, updatedAt,
    latest: target ? { version: target, versionCode: versionCodeOf(target) } : null,
    versions: Object.fromEntries(included),
  }
}
async function commitRelease(store, source, archive, now, publicRead, environment, dryRun) {
  const time = Date.parse(now())
  if (!Number.isFinite(time)) throw new Error('发布时钟无效')
  const updatedAt = new Date(Math.max(time, archive.updatedAt ? Date.parse(archive.updatedAt) + 1 : time)).toISOString()
  const feeds = PLATFORMS.map(platform => {
    const path = `release-${platform}.json`
    const bytes = serialize(platformRelease(archive.versions, platform, updatedAt))
    if (bytes.length > 4 * 1024 ** 2) throw new Error('平台更新快照超过客户端大小限制')
    return { path, bytes }
  })
  if (dryRun) return
  // WebDAV 是原始历史/人工状态真源；先保存，再重建可重复写入的 OSS 投影。
  await store.assertOwner?.()
  await source.save({ updatedAt, versions: archive.versions }, archive.etag)
  for (const { path, bytes } of feeds) {
    await store.put(path, bytes)
    const result = await publicRead(storeUrl(environment.OTA_PUBLIC_BASE_URL, path))
    if (!result.bytes || sha256(result.bytes) !== sha256(bytes)) throw new Error('公开平台快照校验失败，请重试发布')
  }
}

/** 不跟随重定向；WebDAV TLS 例外仅作用于明确的源请求。 */
export async function readRemote(url, { file, discard = false, authorization, insecure = false, limit = 4 * 1024 ** 2 } = {}) {
  const hash = createHash('sha256')
  let size = 0
  const chunks = []
  const response = await new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? https : http).get(url, { ...(url.startsWith('https:') ? { rejectUnauthorized: !insecure } : {}), headers: { 'Cache-Control': 'no-cache', ...(authorization ? { authorization } : {}) } }, resolve)
    req.setTimeout(120000, () => req.destroy(new Error('远端读取超时')))
    req.on('error', () => reject(new Error('远端读取失败，请检查连接与 TLS')))
  })
  if (response.statusCode !== 200) { response.resume(); throw new Error(`远端读取失败：HTTP ${response.statusCode}`) }
  const meter = new Transform({ transform(chunk, _encoding, done) {
    size += chunk.length
    if (size > limit) { done(new Error('远端文件超过大小限制')); return }
    hash.update(chunk)
    if (!file && !discard) chunks.push(chunk)
    done(null, chunk)
  } })
  if (file) await pipeline(response, meter, createWriteStream(file, { mode: 0o600 }))
  else await pipeline(response, meter, new Writable({ write(_chunk, _encoding, done) { done() } }))
  return { size, sha256: hash.digest('hex'), ...(file || discard ? {} : { bytes: Buffer.concat(chunks) }) }
}

export async function prepareCandidate(tag, { environment = process.env, inspect = inspectApk, read = readRemote } = {}) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !isValidVersion(parseVersion(tag))) throw new Error('需要正式 tag')
  const config = webdavConfiguration(environment)
  const base = new URL(`release/${tag}/`, config.base).href
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-mobile-release-'))
  const cleanup = () => rmSync(temporary, { recursive: true, force: true })
  try {
    const options = { authorization: config.authorization, insecure: config.insecure }
    const { info, previousTag } = validateCandidate(JSON.parse((await read(storeUrl(base, '.mobile-release-info/release-entry.json'), options)).bytes.toString()), tag.slice(1))
    if (info.changelog.path !== '.mobile-release-info/changelog.md') throw new Error('候选日志源路径不正确')
    const markdown = await read(storeUrl(base, info.changelog.path), options)
    if (markdown.sha256 !== info.changelog.sha256 || JSON.stringify(changelogItems(markdown.bytes.toString())) !== JSON.stringify(info.changelog.items)) throw new Error('WebDAV 日志与候选快照摘要不一致')
    const expectedCertificate = environment.OTA_ANDROID_CERT_SHA256?.replaceAll(':', '').toLowerCase()
    if (!/^[a-f\d]{64}$/.test(expectedCertificate ?? '')) throw new Error('同步必须配置可信的 OTA_ANDROID_CERT_SHA256（正式 APK 签名公钥指纹）')
    const files = []
    for (const artifact of info.android.artifacts) {
      const file = join(temporary, basename(artifact.path))
      const result = await read(storeUrl(base, artifact.path), { ...options, file, limit: artifact.size })
      if (result.size !== artifact.size || result.sha256 !== artifact.sha256) throw new Error('WebDAV APK 与候选快照摘要不一致')
      const actual = inspect(file, { environment })
      if (actual.certificateSha256 !== expectedCertificate || actual.certificateSha256 !== info.android.certificateSha256 || actual.applicationId !== info.android.applicationId || actual.version !== info.version || actual.versionCode !== info.android.versionCode || actual.minSdk !== info.android.minSdk || !actual.abis.includes(artifact.abi)) throw new Error('实际 APK 身份或正式签名与可信配置不一致')
      files.push({ file, artifact })
    }
    if (environment.OTA_IOS_APP_STORE_URL) {
      if (!officialStore(environment.OTA_IOS_APP_STORE_URL)) throw new Error('OTA_IOS_APP_STORE_URL 必须是官方 App Store 应用链接')
      info.ios = { bundleId: 'com.chaitin.monkeyai', appStoreUrl: environment.OTA_IOS_APP_STORE_URL }
    }
    const final = structuredClone(info)
    final.android.artifacts = files.map(({ artifact }) => ({ ...artifact, path: `apk/${basename(artifact.path)}` }))
    const readPrevious = async previousTag => {
      if (!/^v\d+\.\d+\.\d+$/.test(previousTag) || !isValidVersion(parseVersion(previousTag))) throw new Error('前序 tag 不合法')
      const previousBase = new URL(`release/${previousTag}/`, config.base).href
      const previous = validateCandidate(JSON.parse((await read(storeUrl(previousBase, '.mobile-release-info/release-entry.json'), options)).bytes.toString()), previousTag.slice(1))
      const notes = await read(storeUrl(previousBase, '.mobile-release-info/changelog.md'), options)
      if (notes.sha256 !== previous.info.changelog.sha256 || JSON.stringify(changelogItems(notes.bytes.toString())) !== JSON.stringify(previous.info.changelog.items)) throw new Error('前序候选日志摘要不一致')
      return previous
    }
    return { info: final, previousTag, files, cleanup, readPrevious }
  } catch (error) { cleanup(); throw error }
}

export async function publishMobileRelease(command, options, { store, source, prepare = prepareCandidate, environment = process.env, publicRead = readRemote, now = () => new Date().toISOString(), log = console.log } = {}) {
  const version = options.version ?? options.tag?.replace(/^v/, '')
  if (!validVersion(version ?? '')) throw new Error('请提供合法 --version 或 --tag')
  if (!['sync', 'alter-platforms', 'list-changelog', 'alter-changelog'].includes(command)) throw new Error('未知移动端发布子命令')
  if (command === 'sync' ? (!options.tag || options.version) : (!options.version || options.tag)) throw new Error('sync 使用 --tag，其余命令使用 --version，不能同时传入')
  const dryRun = Boolean(options['dry-run'])
  source ??= createWebdavPublicationStore(environment)
  if (command === 'list-changelog') {
    const { info, etag } = getInfo(await readState(source), version)
    const result = { version, etag, items: info.changelog.items }
    log(options.json ? JSON.stringify(result, null, 2) : `${version} · ETag ${etag}\n${result.items.map((item, i) => `${i + 1}. ${item}`).join('\n')}`)
    return result
  }
  let candidate
  try {
    // 建立完整本地快照再取得 OSS 锁，避免 WebDAV 下载长时间占锁。
    if (command === 'sync') candidate = await prepare(options.tag, { environment })
    const mutate = async () => {
      // 从 WebDAV 读取完整原始历史与人工状态，不以 OSS 五版快照作为真源。
      const archive = await readArchive(store, source)
      if (command === 'sync') {
        const existing = archive.versions[version]
        const initialPlatforms = platformList(options['published-platforms'])
        let info = validateInfo(candidate.info, version)
        const skipped = []
        if (existing) {
          const old = validatePublishedInfo(existing, version)
          const identity = value => { const clone = structuredClone(value); delete clone.changelog.items; delete clone.platforms; delete clone.publishedAt; return JSON.stringify(clone) }
          if (!old.android && !old.ios && !old.harmonyos && !old.platforms.length) {
            const notesIdentity = value => JSON.stringify({ version: value.version, tag: value.tag, commit: value.commit, changelog: { ...value.changelog, items: [] } })
            if (notesIdentity(old) !== notesIdentity(info)) throw new Error('同版本日志归档身份不同，拒绝覆盖')
            info = { ...info, changelog: old.changelog, platforms: old.platforms, publishedAt: old.publishedAt }
          } else {
            if (identity(old) !== identity(info)) throw new Error('同版本身份或 APK 不同，拒绝覆盖正式版本')
            info = old
          }
        } else if (Object.keys(archive.versions).length) {
          // 中间 tag 的原始日志独立保留在 WebDAV 状态，公开平台快照再按发布区间合并。
          const minimum = Object.keys(archive.versions).sort(compareVersions)[0]
          let previousTag = candidate.previousTag
          if (!previousTag) throw new Error('缺少候选前序 tag，不能静默跳过日志')
          for (let count = 0; !archive.versions[previousTag.slice(1)] && compareVersions(previousTag, minimum) > 0; count++) {
            if (count >= 500 || !candidate.readPrevious) throw new Error('缺少中间版本候选日志，不能静默跳过')
            const previous = await candidate.readPrevious(previousTag)
            const previousInfo = validateInfo(previous.info, previousTag.slice(1))
            if (!previous.previousTag?.startsWith('v') || !isValidVersion(parseVersion(previous.previousTag)) || compareVersions(previous.previousTag, previousTag) >= 0) throw new Error('前序候选链未向旧版本推进')
            skipped.unshift({ version: previousInfo.version, tag: previousInfo.tag, commit: previousInfo.commit, changelog: previousInfo.changelog, platforms: [], publishedAt: null })
            previousTag = previous.previousTag
          }
        }
        const record = archive.versions[version]
        if (record && options['published-platforms'] !== undefined && JSON.stringify(initialPlatforms) !== JSON.stringify(record.platforms)) throw new Error('已有版本请用 alter-platforms 修改平台，不通过 sync 重置')
        for (const platform of initialPlatforms) checkPlatform(info, platform)
        if (!record) info = { ...info, platforms: initialPlatforms, publishedAt: initialPlatforms.length ? now() : null }
        for (let index = 0; !dryRun && index < candidate.files.length; index++) {
          const { file, artifact } = candidate.files[index]
          const path = info.android.artifacts[index].path
          const old = await store.get(path)
          if (old && (old.bytes.length !== artifact.size || sha256(old.bytes) !== artifact.sha256)) throw new Error('OSS 已有同版本不同 APK，拒绝覆盖')
          if (!old) await store.put(path, file, { immutable: true, contentType: 'application/vnd.android.package-archive' })
          const verification = await publicRead(storeUrl(environment.OTA_PUBLIC_BASE_URL, path), { limit: artifact.size, discard: true })
          if (verification.sha256 !== artifact.sha256 || verification.size !== artifact.size) throw new Error('OSS 公开下载 APK 校验失败，不推进索引')
        }
        for (const previous of skipped) {
          validatePublishedInfo(previous, previous.version)
          archive.versions[previous.version] = previous
        }
        validatePublishedInfo(info, info.version)
        archive.versions[version] = info
      } else {
        const { info, etag } = getInfo(archive, version)
        if (command === 'alter-platforms') {
          const add = platformList(options.add)
          const remove = platformList(options.remove)
          if (!add.length && !remove.length) throw new Error('请指定 --add 或 --remove 平台')
          if (add.some(platform => remove.includes(platform))) throw new Error('同一平台不能同时添加和移除')
          for (const platform of add) checkPlatform(info, platform)
          info.platforms = PLATFORMS.filter(platform => !remove.includes(platform) && (add.includes(platform) || info.platforms.includes(platform)))
          if (info.platforms.length && !info.publishedAt) info.publishedAt = now()
          archive.versions[version] = info
        } else {
          const operations = ['add', 'set', 'remove', 'items-file'].filter(key => options[key] !== undefined)
          if (operations.length !== 1) throw new Error('日志每次只接受一种编辑操作')
          const operation = operations[0]
          if (operation !== 'add' && (!options['if-match'] || options['if-match'] !== etag)) throw new Error('ETag 不匹配，请重新 list-changelog 后再编辑')
          const items = [...info.changelog.items]
          if (operation === 'items-file') info.changelog.items = itemsValid(JSON.parse(readFileSync(options['items-file'], 'utf8')))
          else if (operation === 'add') info.changelog.items = itemsValid([...items, options.add])
          else {
            if (!/^[1-9]\d*$/.test(options[operation])) throw new Error('条目编号从 1 开始')
            const index = Number(options[operation]) - 1
            if (index >= items.length) throw new Error('条目编号越界')
            if (operation === 'set') items[index] = options.text
            else items.splice(index, 1)
            info.changelog.items = itemsValid(items)
          }
          log(JSON.stringify({ before: getInfo(archive, version).info.changelog.items, after: info.changelog.items }, null, 2))
          archive.versions[version] = info
        }
      }
      await commitRelease(store, source, archive, now, publicRead, environment, dryRun)
      if (dryRun) { log(`预演：${command} ${version}，不写 WebDAV 或 OSS`); return }
      log(`${command} ${version} 完成`)
    }
    return await (dryRun ? mutate() : store.lock(mutate))
  } finally { candidate?.cleanup() }
}

if (isMain(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
      ...['tag', 'version', 'published-platforms', 'add', 'remove', 'set', 'text', 'items-file', 'if-match'].map(key => [key, { type: 'string' }]),
      ...['dry-run', 'json', 'help'].map(key => [key, { type: 'boolean' }]),
    ]) })
    if (values.help || !positionals.length) {
      console.log('用法：node scripts/publish-mobile-release.mjs <sync|alter-platforms|list-changelog|alter-changelog> [--tag vYY.MDD.N | --version YY.MDD.N] [--dry-run]\n配置与示例：mobile/docs/OTA.md')
    } else {
      if (positionals.length !== 1) throw new Error('只允许一个子命令')
      const config = ossConfiguration()
      await publishMobileRelease(positionals[0], values, { store: createOssStore(config), environment: { ...process.env, OTA_PUBLIC_BASE_URL: config.publicBase } })
    }
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
