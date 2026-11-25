/**
 * [INPUT]: WebDAV tag 候选、阿里云 OSS 环境变量、AGC 应用市场凭据、显式的平台发布操作。
 * [OUTPUT]: WebDAV 完整发布状态、OSS APK/平台快照、可选的 AGC App Pack；OSS 不保存独立版本 JSON。
 * [POS]: 人工移动端分发入口，不构建、不签名、不自动操作 App Store。
 * [PROTOCOL]: 见 mobile/docs/OTA.md；所有写命令共用分发根发布锁。
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Transform, Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { webdavConfiguration } from './artifact-webdav.mjs'
import { changelogItems, inspectApk, sha256 } from './mobile-release-info.mjs'
import { createOssStore, ossConfiguration, safeRelativePath } from './mobile-oss.mjs'
import { publicationRequest } from './mobile-webdav-state.mjs'
import { mergeEnvFile } from './env-file.mjs'
import { appGalleryConfiguration, uploadAppPackage } from './harmonyos-appgallery.mjs'
import { createProgress, formatBytes } from './progress.mjs'
import { compareVersions, isValidVersion, parseVersion, versionCodeOf } from './version-format.mjs'

const PLATFORMS = ['android', 'ios', 'harmonyos']
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/**
 * 远端安装包的本地缓存目录。
 *
 * APK 与 App Pack 都是百兆级，同一个 tag 常常要重跑（改 OSS 平台标记、补传应用市场），
 * 每次都从 WebDAV 重下几分钟没有意义。缓存目录不进仓库、不进发行物，只是本机加速。
 *
 * 关闭：MONKEYAI_RELEASE_CACHE=0；换位置：MONKEYAI_RELEASE_CACHE_DIR=<目录>。
 */
export function releaseCache(environment = process.env) {
  if ((environment.MONKEYAI_RELEASE_CACHE ?? '').trim() === '0') return null
  const configured = environment.MONKEYAI_RELEASE_CACHE_DIR?.trim()
  return configured ? resolve(configured) : join(root, '.cache/release-packages')
}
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
const IOS_BUNDLE_ID = 'com.chaitin.monkeyai'
const IOS_CHANNELS = ['app-store', 'testflight']
function testFlight(url) {
  try { const value = new URL(url); return value.protocol === 'https:' && value.hostname === 'testflight.apple.com' && !value.username && !value.password && /^\/join\/[A-Za-z0-9]+$/.test(value.pathname) } catch { return false }
}
function iosChannel(value) {
  if (value === undefined) return 'app-store'
  if (!IOS_CHANNELS.includes(value)) throw new Error('iOS 渠道只允许 app-store 或 testflight')
  return value
}
/**
 * iOS 只有跳转链接，没有安装产物，bundleId 固定；渠道决定主链接。
 * App Store 链接存在时一并保留：旧客户端不认 TestFlight 字段，至少还能打开商店页。
 */
function iosMetadata(environment, channel = 'app-store') {
  if (!IOS_CHANNELS.includes(channel)) throw new Error('iOS 渠道只允许 app-store 或 testflight')
  const store = environment.OTA_IOS_APP_STORE_URL || undefined
  const beta = environment.OTA_IOS_TESTFLIGHT_URL || undefined
  if (store && !officialStore(store)) throw new Error('OTA_IOS_APP_STORE_URL 必须是官方 App Store 应用链接')
  if (beta && !testFlight(beta)) throw new Error('OTA_IOS_TESTFLIGHT_URL 必须是 TestFlight 邀请链接')
  if (channel === 'testflight') {
    if (!beta) throw new Error('testflight 渠道需要配置 OTA_IOS_TESTFLIGHT_URL')
    return { bundleId: IOS_BUNDLE_ID, channel, ...(store ? { appStoreUrl: store } : {}), testFlightUrl: beta }
  }
  if (!store) throw new Error('app-store 渠道需要配置 OTA_IOS_APP_STORE_URL')
  return { bundleId: IOS_BUNDLE_ID, channel, appStoreUrl: store }
}
function validateIos(value) {
  if (!value || typeof value !== 'object' || value.bundleId !== IOS_BUNDLE_ID) throw new Error('iOS 下载元数据不完整')
  const channel = iosChannel(value.channel)
  if (value.appStoreUrl !== undefined && !officialStore(value.appStoreUrl)) throw new Error('iOS App Store 地址无效')
  if (value.testFlightUrl !== undefined && !testFlight(value.testFlightUrl)) throw new Error('iOS TestFlight 地址无效')
  if (channel === 'testflight' ? !value.testFlightUrl : !value.appStoreUrl) throw new Error('iOS 下载元数据未就绪')
  return {
    bundleId: value.bundleId, channel,
    ...(value.appStoreUrl ? { appStoreUrl: value.appStoreUrl } : {}),
    ...(value.testFlightUrl ? { testFlightUrl: value.testFlightUrl } : {}),
  }
}
function iosReady(ios) { try { validateIos(ios); return true } catch { return false } }
/**
 * 鸿蒙只有应用市场跳转链接，没有安装产物，也不从环境变量取：
 * 内测期每个版本的市场链接都不同，必须由发布命令按版本显式给出。
 */
function httpsUrl(value, message) {
  let url
  try { url = new URL(value) } catch { throw new Error(message) }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error(message)
  return url.href
}
function harmonyosMetadata(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('--add harmonyos 需要 --download-url 指定本版本的应用市场链接')
  return { downloadUrl: httpsUrl(value.trim(), '--download-url 必须是无凭据的 HTTPS 地址') }
}
function validateHarmonyos(value) {
  if (!value || typeof value !== 'object') throw new Error('鸿蒙下载元数据不完整')
  return { downloadUrl: httpsUrl(value.downloadUrl, '鸿蒙下载地址必须是无凭据的 HTTPS 地址') }
}
function harmonyosReady(harmonyos) { try { validateHarmonyos(harmonyos); return true } catch { return false } }
function validateInfo(info, version) {
  if (!info || info.version !== version || !validVersion(version) || info.tag !== `v${version}` || !/^[a-f\d]{40,64}$/.test(info.commit ?? '')) throw new Error('候选版本身份不合法')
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
  if (result.changelog) {
    delete result.changelog.fromTag
    delete result.changelog.toTag
  }
  if (result.ios !== undefined) result.ios = validateIos(result.ios)
  if (result.harmonyos !== undefined) result.harmonyos = validateHarmonyos(result.harmonyos)
  return result
}
/** CI 候选是 changelog 的唯一来源；校验其结构，但不写进发布状态。 */
function validateCandidate(value, version) {
  const info = validateInfo(value, version)
  itemsValid(info.changelog?.items)
  // 旧 WebDAV tag 快照不可改写；仅在输入端兼容其旧来源字段，不写回公开协议。
  const previousTag = value.previousTag ?? value.changelog?.fromTag
  if (typeof previousTag !== 'string' || !previousTag.startsWith('v') || !isValidVersion(parseVersion(previousTag)) || compareVersions(previousTag, info.tag) >= 0) throw new Error('候选前序 tag 无效')
  if (value.changelog.toTag !== undefined && value.changelog.toTag !== info.tag) throw new Error('候选目标 tag 无效')
  return { info, previousTag }
}
function checkPlatform(info, platform) {
  if (platform === 'android' && info.android?.artifacts?.length) return
  if (platform === 'ios' && iosReady(info.ios)) return
  if (platform === 'harmonyos' && harmonyosReady(info.harmonyos)) return
  throw new Error(`${platform} 下载元数据未就绪，不能标注公开发布`)
}
function getInfo(archive, version) {
  const source = archive.versions[version]
  if (!source) throw new Error(`找不到版本 ${version}；请先 sync，或确认该 tag 已由 CI 上传候选`)
  return { info: source }
}
/**
 * 重建完整版本表，不依赖任何私有状态文件：
 * - 平台归属：版本出现在哪个 release-<platform>.json 里
 * - 首次发布时间：CI 候选里的 tag 提交时间
 * - 完整版本列表：WebDAV release/ 下的 tag 目录
 */
async function readArchive(store, { listTags, readCandidate, readPublished }) {
  // 1. 三个公开快照只用来取最大 updatedAt；release-ios.json 同时兜底旧版本的 iOS 跳转信息。
  let updatedAt = null
  const snapshotIos = {}
  const snapshotHarmonyos = {}
  for (const platform of PLATFORMS) {
    const object = await store.get(`release-${platform}.json`)
    if (!object) continue
    const release = parse(object)
    const time = release?.updatedAt
    if (!Number.isFinite(Date.parse(time))) throw new Error('OSS 入口时间无效，不覆盖远端数据')
    if (!updatedAt || Date.parse(time) > Date.parse(updatedAt)) updatedAt = time
    if (platform !== 'ios' && platform !== 'harmonyos') continue
    for (const [version, info] of Object.entries(release?.versions ?? {})) {
      // 旧快照可能缺渠道或链接不完整，忽略后由发布标记或环境变量补齐。
      if (platform === 'ios') { try { snapshotIos[version] = validateIos(info?.ios) } catch { /* 忽略无效历史 */ } }
      // 鸿蒙链接逐版本不同，发布标记是唯一真源；快照只作为标记丢失时的兜底。
      else { try { snapshotHarmonyos[version] = validateHarmonyos(info?.harmonyos) } catch { /* 忽略无效历史 */ } }
    }
  }

  // 2. tag 目录给出完整版本表，比公开五版窗口更全。
  const entries = (await listTags())
    .filter(entry => /^v\d+\.\d+\.\d+$/.test(entry.tag) && isValidVersion(parseVersion(entry.tag)))
    .sort((a, b) => compareVersions(a.tag, b.tag))
  if (!entries.length) throw new Error('WebDAV release/ 下没有可比对的 tag 目录，拒绝发布')

  // 3. 版本元数据来自 CI 候选，平台归属与 iOS 渠道来自各 tag 自己的发布标记。
  const versions = {}
  for (const { tag, lastModified } of entries) {
    const { platforms, ios: markerIos, harmonyos: markerHarmonyos } = await readPublished(tag)
    const record = await readCandidate(tag)
    if (!record) {
      // 标记说它发布过，却读不到候选：宁可失败也不能用空元数据覆盖线上快照。
      if (platforms.length) throw new Error(`${tag} 已标记发布到 ${platforms.join(',')}，但 WebDAV 缺少 CI 候选，无法确定发布元数据`)
      continue
    }
    // 旧候选没有 publishedAt：退回目录修改时间，不让历史版本因为一个字段无法发布。
    const publishedAt = record.publishedAt ?? lastModified
    if (typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) throw new Error(`${tag} 无法确定首次发布时间（候选缺 publishedAt，目录也没有 Last-Modified）`)
    const ios = markerIos ?? snapshotIos[tag.slice(1)]
    const harmonyos = markerHarmonyos ?? snapshotHarmonyos[tag.slice(1)]
    versions[tag.slice(1)] = { ...record, publishedAt, platforms, ...(ios ? { ios } : {}), ...(harmonyos ? { harmonyos } : {}) }
  }
  return { updatedAt, versions }
}
/** 读单个 tag 的 CI 候选；目录存在但没有候选文件时返回 null（旧 tag 未上传元数据）。 */
export function candidateReader(environment = process.env, read = readRemote) {
  const config = webdavConfiguration(environment)
  const options = { authorization: config.authorization, insecure: config.insecure }
  return async tag => {
    const base = new URL(`release/${tag}/`, config.base).href
    let fetched
    try { fetched = await read(storeUrl(base, '.mobile-release-info/release-entry.json'), options) } catch (error) {
      if (/HTTP 404/.test(error.message)) return null
      throw error
    }
    // 缺失的候选可能被前端回落成站点首页，等同 404。
    if (isMissingFallback(fetched)) return null
    const { info } = validateCandidate(JSON.parse(fetched.bytes.toString()), tag.slice(1))
    // 统一成 OSS 分发路径，避免与 prepare 的结果在“身份比对”时因路径前缀不同而误判。
    if (info.android) {
      info.android = {
        ...info.android,
        artifacts: info.android.artifacts.map(artifact => ({ ...artifact, path: `apk/${artifact.path.split('/').pop()}` })),
      }
    }
    // 新候选带 tag 提交时间；旧候选没有该字段时由 readArchive 用目录时间兜底。
    return typeof info.publishedAt === 'string' && Number.isFinite(Date.parse(info.publishedAt)) ? info : { ...info, publishedAt: null }
  }
}

/**
 * 每个 tag 目录下的一份小标记：该版本已发布到哪些平台、iOS 使用哪个渠道和链接、
 * 鸿蒙跳转哪个应用市场地址。
 *
 * 不放在中心状态文件里，因为五版窗口外的版本仍要被记住；也不写进 CI 候选，
 * 否则重跑 tag 构建会覆盖人工发布状态。文件很小，随 tag 生命周期存在。
 */
export const PUBLISHED_PATH = '.mobile-release-info/published.json'
/** 固定下载入口：每次同步最新版本时覆盖，不进客户端协议。 */
export const LATEST_APK_PATH = 'apk/MonkeyAI-latest.apk'
export function publishedStore(environment = process.env, request = publicationRequest) {
  const config = webdavConfiguration(environment)
  const options = { authorization: config.authorization, insecure: config.insecure }
  return {
    async read(tag) {
      const url = new URL(`release/${tag}/`, config.base).href + PUBLISHED_PATH
      const result = await request(url, { method: 'GET', ...options })
      if (isMissingFallback(result)) return { platforms: [] }
      if (result.status !== 200) throw new Error(`WebDAV 发布标记读取失败：HTTP ${result.status}`)
      let value
      try { value = JSON.parse(result.bytes.toString('utf8')) } catch { throw new Error(`${tag} 的发布标记不是有效 JSON`) }
      const platforms = value?.platforms
      if (!Array.isArray(platforms) || platforms.some(platform => !PLATFORMS.includes(platform)) || new Set(platforms).size !== platforms.length) throw new Error(`${tag} 的发布标记平台列表无效`)
      return {
        platforms,
        ...(value.ios === undefined ? {} : { ios: validateIos(value.ios) }),
        ...(value.harmonyos === undefined ? {} : { harmonyos: validateHarmonyos(value.harmonyos) }),
      }
    },
    async write(tag, { platforms, ios, harmonyos }) {
      const url = new URL(`release/${tag}/`, config.base).href + PUBLISHED_PATH
      const record = { platforms: [...platforms], ...(ios ? { ios } : {}), ...(harmonyos ? { harmonyos } : {}) }
      const body = Buffer.from(JSON.stringify(record, null, 2) + '\n')
      const result = await request(url, { method: 'PUT', ...options, body, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
      if (![200, 201, 204].includes(result.status)) throw new Error(`WebDAV 发布标记写入失败：HTTP ${result.status}`)
      // 读回校验：写入成功但内容不符时不能继续更新快照。
      const saved = await this.read(tag)
      if (JSON.stringify(saved) !== JSON.stringify(record)) throw new Error(`${tag} 的发布标记读回校验失败`)
    },
  }
}
/**
 * multistatus 的命名空间前缀由服务端自选：Apache 用 D，wsgidav/Cheroot 用 ns0，
 * 也可能整份文档不写前缀。按字面前缀匹配会在换服务端后静默解析成空列表，
 * 于是「有 tag 却说没有」，所以只认元素名。
 */
const XML_RESPONSE = /<(?:[\w.-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?response>/gi
function responseBlocks(xml) { return [...xml.matchAll(XML_RESPONSE)].map(match => match[1]) }
function elementText(xml, name) {
  return new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([^<]*)<\\/(?:[\\w.-]+:)?${name}>`, 'i').exec(xml)?.[1]
}
/** 比较用解码后的 pathname：RFC 4918 允许 href 是绝对 URL，中文与空格也会被百分号编码。 */
function hrefPath(href, base) {
  let pathname
  try { pathname = new URL(href, base).pathname } catch { return null }
  // 含非法转义的 href 不该整条丢掉：退回原样路径，交给上层的目录名规则判断。
  try { pathname = decodeURIComponent(pathname) } catch { /* 保留编码前形式 */ }
  return pathname.replace(/\/+$/, '')
}
/**
 * 列出 WebDAV release/ 下的 tag 目录，并带回目录的 Last-Modified。
 *
 * 旧 tag 的候选里没有 publishedAt（那时还没写入 tag 提交时间），
 * 用目录修改时间兜底，避免为了一个字段重跑整条 CI。
 */
export function tagLister(environment = process.env, request = publicationRequest) {
  const config = webdavConfiguration(environment)
  const base = new URL('release/', config.base).href
  return async () => {
    const listing = await request(base, { method: 'PROPFIND', authorization: config.authorization, insecure: config.insecure, headers: { Depth: '1' } })
    if (![200, 207].includes(listing.status)) throw new Error(`WebDAV tag 目录读取失败：HTTP ${listing.status}`)
    const basePath = hrefPath(base, base)
    const entries = []
    for (const block of responseBlocks(listing.bytes.toString('utf8'))) {
      const href = elementText(block, 'href')
      if (!href) continue
      const path = hrefPath(href, base)
      if (!path) continue
      // 跳过集合本身，只保留下一层目录。
      if (path === basePath || !path.startsWith(basePath + '/')) continue
      const name = path.slice(basePath.length + 1)
      if (name.includes('/')) continue
      const modified = elementText(block, 'getlastmodified')
      entries.push({ tag: name, lastModified: modified && Number.isFinite(Date.parse(modified)) ? new Date(modified).toISOString() : null })
    }
    return entries
  }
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
    // 商店跳转链接只对本平台快照有意义，避免其他平台客户端解析到不支持的商店地址。
    if (platform !== 'ios') delete info.ios
    if (platform !== 'harmonyos') delete info.harmonyos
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
async function commitRelease(store, archive, now, publicRead, environment, dryRun, notes) {
  const time = Date.parse(now())
  if (!Number.isFinite(time)) throw new Error('发布时钟无效')
  const updatedAt = new Date(Math.max(time, archive.updatedAt ? Date.parse(archive.updatedAt) + 1 : time)).toISOString()
  // changelog 只认 CI 候选：按 tag 读取，一次运行内同一 tag 不重复下载。
  const loaded = new Map()
  const filled = {}
  for (const [version, record] of Object.entries(archive.versions).sort((a, b) => compareVersions(a[0], b[0]))) {
    if (!loaded.has(record.tag)) loaded.set(record.tag, await notes(record))
    filled[version] = { ...record, changelog: { items: loaded.get(record.tag) } }
  }
  const feeds = PLATFORMS.map(platform => {
    const path = `release-${platform}.json`
    const bytes = serialize(platformRelease(filled, platform, updatedAt))
    if (bytes.length > 4 * 1024 ** 2) throw new Error('平台更新快照超过客户端大小限制')
    return { path, bytes }
  })
  if (dryRun) return
  // 只有 OSS 三份快照是真源；changelog 不回写，始终以 CI 候选为准。
  await store.assertOwner?.()
  for (const { path, bytes } of feeds) {
    await store.put(path, bytes)
    const result = await publicRead(storeUrl(environment.OTA_PUBLIC_BASE_URL, path))
    if (!result.bytes || sha256(result.bytes) !== sha256(bytes)) throw new Error('公开平台快照校验失败，请重试发布')
  }
}

/** 不跟随重定向；WebDAV TLS 例外仅作用于明确的源请求。 */
export async function readRemote(url, { file, discard = false, authorization, insecure = false, limit = 4 * 1024 ** 2, onProgress } = {}) {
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
    // 进度用累计字节数：调用方不需要自己加。
    onProgress?.(size)
    done(null, chunk)
  } })
  if (file) await pipeline(response, meter, createWriteStream(file, { mode: 0o600 }))
  else await pipeline(response, meter, new Writable({ write(_chunk, _encoding, done) { done() } }))
  return { size, sha256: hash.digest('hex'), contentType: response.headers['content-type'], ...(file || discard ? {} : { bytes: Buffer.concat(chunks) }) }
}

/**
 * 有的 WebDAV 前端把缺失路径回落到站点首页：200 + text/html + 一整页 HTML。
 * 这与 404 同义，必须按「文件不存在」处理；否则会把首页 HTML 交给 JSON.parse，
 * 报成「发布标记不是有效 JSON」这种误导性错误。真正的损坏文件仍是 application/json，
 * 继续 fail-closed，不降级成空状态。
 */
function isMissingFallback({ status, contentType }) {
  // readRemote 在非 200 时直接抛错，所以没有 status 的调用点只可能是成功响应。
  const code = status ?? 200
  return code === 404 || (code === 200 && /^text\/html/i.test(contentType ?? ''))
}

/**
 * 下载前问一次长度，只用于进度条。HEAD 失败或没有 Content-Length 时返回 0，
 * 调用方退化成一个不知道总量的传输，不影响下载本身。
 */
function remoteLength(url, { authorization, insecure = false } = {}) {
  return new Promise(resolve => {
    const req = (url.startsWith('https:') ? https : http).request(url, {
      method: 'HEAD',
      ...(url.startsWith('https:') ? { rejectUnauthorized: !insecure } : {}),
      headers: { ...(authorization ? { authorization } : {}) },
    }, response => {
      response.resume()
      const value = Number(response.headers['content-length'])
      resolve(response.statusCode === 200 && Number.isSafeInteger(value) && value > 0 ? value : 0)
    })
    req.setTimeout(15_000, () => req.destroy())
    req.on('error', () => resolve(0))
    req.end()
  })
}

/**
 * 本地文件的摘要与大小；缓存命中判定要用与远端清单同一套 sha256。
 * 251 MB 的包读一遍约一秒，比重新下载快一个数量级。
 */
async function fileDigest(file) {
  const hash = createHash('sha256')
  let size = 0
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('data', chunk => { size += chunk.length; hash.update(chunk) })
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return { size, sha256: hash.digest('hex') }
}

/**
 * 取一个远端安装包，优先用本地缓存。
 *
 * 缓存以文件名为键、以摘要为准：同名文件存在但摘要对不上（重新出过包、上次下到一半、
 * 文件被改动）一律丢弃重下，绝不把不可信的字节交给后续的上传或校验。
 *
 * 下载先写 `<name>.<pid>.part` 再改名，中断不会在缓存里留下半截文件冒充完整包；
 * 带 pid 是为了两次 sync 同时跑同一个 tag 时不互相截断。
 */
async function fetchPackage(url, { name, sha256: expected, size: expectedSize, cache, directory, read, options, onProgress, log }) {
  if (!cache) {
    const file = join(directory, name)
    const result = await read(url, { ...options, file, limit: expectedSize || 4 * 1024 ** 3, onProgress })
    if (expected && result.sha256 !== expected) throw new Error(`${name} 与期望摘要不一致`)
    return { file, ...result, cached: false }
  }
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  const target = join(cache, name)
  if (existsSync(target)) {
    const actual = await fileDigest(target)
    const sizeOk = !expectedSize || actual.size === expectedSize
    if (actual.sha256 === expected && sizeOk) {
      onProgress?.(actual.size)
      log(`命中本地缓存，跳过下载：${name}（${formatBytes(actual.size)}）`)
      return { file: target, ...actual, cached: true }
    }
    rmSync(target, { force: true })
    log(`本地缓存与远端清单不符，重新下载：${name}`)
  }
  const part = `${target}.${process.pid}.part`
  try {
    const result = await read(url, { ...options, file: part, limit: expectedSize || 4 * 1024 ** 3, onProgress })
    if (expected && result.sha256 !== expected) throw new Error(`${name} 与期望摘要不一致`)
    renameSync(part, target)
    return { file: target, ...result, cached: false }
  } catch (error) {
    rmSync(part, { force: true })
    throw error
  }
}

/**
 * 取本 tag 的鸿蒙 App Pack。
 *
 * 用 package-ohos 生成的 SHA256SUMS-ohos-arm64.txt 挑包：清单里既有文件名也有摘要，
 * 比按命名规则猜文件可靠，也顺手挡掉了未签名包——AGC 会直接拒收那种包。
 */
export async function harmonyosAppPack(tag, { environment = process.env, read = readRemote, directory, log = () => {}, progress = () => null } = {}) {
  const config = webdavConfiguration(environment)
  const base = new URL(`release/${tag}/ohos/arm64/`, config.base).href
  const options = { authorization: config.authorization, insecure: config.insecure }
  const manifest = await read(storeUrl(base, 'SHA256SUMS-ohos-arm64.txt'), options)
  const entries = manifest.bytes.toString('utf8').split('\n')
    .map(line => /^([a-f\d]{64})\s+(\S+\.app)$/.exec(line.trim()))
    .filter(Boolean)
    .map(([, hash, name]) => ({ hash, name }))
  if (!entries.length) throw new Error(`${tag} 的鸿蒙校验清单里没有 .app；请确认该 tag 的鸿蒙 job 已出包`)
  const pack = entries.find(entry => !/-unsigned\.app$/.test(entry.name))
  if (!pack) throw new Error(`${tag} 只有未签名的鸿蒙 App Pack，应用市场只接受正式签名的包`)
  const url = storeUrl(base, pack.name)
  const expected = await remoteLength(url, options)
  const reporter = progress(`下载鸿蒙 App Pack ${pack.name}`, expected)
  try {
    const result = await fetchPackage(url, {
      name: pack.name,
      sha256: pack.hash,
      cache: releaseCache(environment),
      directory,
      read,
      options,
      onProgress: bytes => reporter?.update(bytes),
      log,
    })
    reporter?.done()
    log(`鸿蒙 App Pack 已就绪：${pack.name}（${formatBytes(result.size)}${result.cached ? '，来自本地缓存' : ''}）`)
    return { file: result.file, name: pack.name, size: result.size, sha256: result.sha256, cached: result.cached }
  } catch (error) {
    reporter?.fail()
    throw error
  }
}

export async function prepareCandidate(tag, { environment = process.env, inspect = inspectApk, read = readRemote, appgallery = false, progress = () => null, log = () => {} } = {}) {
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
    const cache = releaseCache(environment)
    const files = []
    for (const artifact of info.android.artifacts) {
      const name = basename(artifact.path)
      // APK 是百兆级文件，没有进度条时看起来像卡死。
      const reporter = progress(`下载 APK ${name}`, artifact.size)
      let result
      try {
        result = await fetchPackage(storeUrl(base, artifact.path), {
          name,
          sha256: artifact.sha256,
          size: artifact.size,
          cache,
          directory: temporary,
          read,
          options,
          onProgress: bytes => reporter?.update(bytes),
          log,
        })
      } catch (error) {
        reporter?.fail()
        throw error
      }
      reporter?.done()
      if (result.size !== artifact.size || result.sha256 !== artifact.sha256) throw new Error('WebDAV APK 与候选快照摘要不一致')
      const actual = inspect(result.file, { environment })
      if (actual.certificateSha256 !== expectedCertificate || actual.certificateSha256 !== info.android.certificateSha256 || actual.applicationId !== info.android.applicationId || actual.version !== info.version || actual.versionCode !== info.android.versionCode || actual.minSdk !== info.android.minSdk || !actual.abis.includes(artifact.abi)) throw new Error('实际 APK 身份或正式签名与可信配置不一致')
      files.push({ file: result.file, artifact, cached: result.cached })
    }
    if (environment.OTA_IOS_APP_STORE_URL) info.ios = iosMetadata(environment, 'app-store')
    const final = structuredClone(info)
    final.android.artifacts = files.map(({ artifact }) => ({ ...artifact, path: `apk/${basename(artifact.path)}` }))
    // App Pack 只在需要上传应用市场时下载：它是两百多兆，普通同步没必要付这个带宽。
    const harmonyos = appgallery ? await harmonyosAppPack(tag, { environment, read, directory: temporary, log, progress }) : null
    const readPrevious = async previousTag => {
      if (!/^v\d+\.\d+\.\d+$/.test(previousTag) || !isValidVersion(parseVersion(previousTag))) throw new Error('前序 tag 不合法')
      const previousBase = new URL(`release/${previousTag}/`, config.base).href
      const previous = validateCandidate(JSON.parse((await read(storeUrl(previousBase, '.mobile-release-info/release-entry.json'), options)).bytes.toString()), previousTag.slice(1))
      const notes = await read(storeUrl(previousBase, '.mobile-release-info/changelog.md'), options)
      if (notes.sha256 !== previous.info.changelog.sha256 || JSON.stringify(changelogItems(notes.bytes.toString())) !== JSON.stringify(previous.info.changelog.items)) throw new Error('前序候选日志摘要不一致')
      return previous
    }
    return { info: final, previousTag, files, ...(harmonyos ? { harmonyos } : {}), cleanup, readPrevious }
  } catch (error) { cleanup(); throw error }
}

export async function publishMobileRelease(command, options, { store, prepare = prepareCandidate, environment = process.env, publicRead = readRemote, now = () => new Date().toISOString(), log = console.log, notes, listTags, readCandidate, readPublished, writePublished, progress = createProgress(), uploadApp = uploadAppPackage, appGalleryConfig = appGalleryConfiguration } = {}) {
  const version = options.version ?? options.tag?.replace(/^v/, '')
  if (!validVersion(version ?? '')) throw new Error('请提供合法 --version 或 --tag')
  if (!['sync', 'alter-platforms'].includes(command)) throw new Error('未知移动端发布子命令；changelog 只认 CI 产物，不支持人工编辑')
  if (command === 'sync' ? (!options.tag || options.version) : (!options.version || options.tag)) throw new Error('sync 使用 --tag，其余命令使用 --version，不能同时传入')
  // 显式渠道在标注 iOS 时按环境变量重新取链接；未指定则沿用发布标记里已记录的信息。
  const channel = options['ios-channel'] === undefined ? undefined : iosChannel(options['ios-channel'])
  if (channel && command === 'alter-platforms' && !(options.add ?? '').split(',').includes('ios')) throw new Error('--ios-channel 只能与 --add ios 一起使用')
  // 鸿蒙内测每个版本的市场链接都不同，所以链接随命令给出，而不是从环境变量取。
  const downloadUrl = options['download-url']
  if (downloadUrl !== undefined && (command !== 'alter-platforms' || !platformList(options.add).includes('harmonyos'))) throw new Error('--download-url 只能与 --add harmonyos 一起使用')
  // 上传应用市场是真实的上架动作，必须显式开关；只在 sync 上有意义。
  const appgallery = Boolean(options.appgallery)
  if (appgallery && command !== 'sync') throw new Error('--appgallery 只能与 sync 一起使用')
  // 凭据先行校验：否则会先下完两百多兆的 App Pack 才因为少个环境变量失败。
  const galleryConfig = appgallery ? appGalleryConfig(environment) : null
  const dryRun = Boolean(options['dry-run'])
  listTags ??= tagLister(environment)
  readCandidate ??= candidateReader(environment, publicRead)
  const published = (readPublished || writePublished) ? null : publishedStore(environment)
  readPublished ??= tag => published.read(tag)
  writePublished ??= (tag, record) => published.write(tag, record)
  notes ??= async record => (await readCandidate(record.tag))?.changelog.items ?? []
  let candidate
  let latestApk = null
  try {
    // 建立完整本地快照再取得 OSS 锁，避免 WebDAV 下载长时间占锁。
    // 预演不下载 App Pack：两百多兆的包在 dry-run 里没有任何用途。
    if (command === 'sync') candidate = await prepare(options.tag, { environment, appgallery: appgallery && !dryRun, progress, log })
    // 应用市场同样放在锁外：一次上传可能要几分钟，不该占着 OSS 的发布锁。
    if (command === 'sync' && appgallery) {
      if (dryRun) {
        log(`预演：跳过上传 ${candidate.harmonyos?.name ?? '鸿蒙 App Pack'} 到应用市场`)
      } else {
        if (!candidate.harmonyos) throw new Error('没有可供上传的鸿蒙 App Pack；请确认该 tag 的鸿蒙 job 已出正式签名包')
        const reporter = progress(`上传鸿蒙 App Pack 到应用市场`, candidate.harmonyos.size)
        let uploaded
        try {
          uploaded = await uploadApp(candidate.harmonyos.file, { config: galleryConfig, log, onProgress: bytes => reporter?.update(bytes) })
        } catch (error) {
          reporter?.fail()
          throw error
        }
        reporter?.done()
        log(`应用市场已收到 ${uploaded.fileName}（${formatBytes(uploaded.size)}，sha256 ${uploaded.sha256.slice(0, 12)}…）`)
      }
    }
    const mutate = async () => {
      // 完整版本表由 OSS 快照 + WebDAV tag 目录推出，没有独立状态文件。
      const archive = await readArchive(store, { listTags, readCandidate, readPublished })
      if (command === 'sync') {
        const initialPlatforms = platformList(options['published-platforms'])
        let info = validateInfo(candidate.info, version)
        const existing = archive.versions[version]
        // iOS 跳转链接是分发元数据，可随渠道调整，不参与“同版本”身份比对。
        const identity = value => { const clone = structuredClone(value); delete clone.changelog; delete clone.platforms; delete clone.publishedAt; delete clone.ios; delete clone.harmonyos; return JSON.stringify(clone) }
        if (existing) {
          // 已登记过：只比身份和 APK。已发布过的以快照为准，未发布的采用本次参数。
          if (identity(existing) !== identity(info)) throw new Error('同版本身份或 APK 不同，拒绝覆盖正式版本')
          info = { ...info, platforms: existing.platforms.length ? existing.platforms : initialPlatforms }
        } else {
          info = { ...info, platforms: initialPlatforms }
        }
        if (channel && !info.platforms.includes('ios')) throw new Error('--ios-channel 只能用于发布到 iOS 的版本')
        if (info.platforms.includes('ios') && (channel || !info.ios)) {
          info = { ...info, ios: channel ? iosMetadata(environment, channel) : info.ios ?? existing?.ios ?? iosMetadata(environment) }
        }
        // 已经发布过才需要保护；未发布的版本允许 sync 设定初始平台列表。
        if (existing?.platforms.length && options['published-platforms'] !== undefined && JSON.stringify(initialPlatforms) !== JSON.stringify(existing.platforms)) throw new Error('已有版本请用 alter-platforms 修改平台，不通过 sync 重置')
        for (const platform of info.platforms) checkPlatform(info, platform)
        const files = candidate.files ?? []
        for (let index = 0; !dryRun && index < files.length; index++) {
          const { file, artifact } = files[index]
          const path = info.android.artifacts[index].path
          const old = await store.get(path)
          if (old && (old.bytes.length !== artifact.size || sha256(old.bytes) !== artifact.sha256)) throw new Error('OSS 已有同版本不同 APK，拒绝覆盖')
          if (!old) {
            // ali-oss 的 progress 给的是 0..1 的比例，换算回字节再交给统一的进度条。
            const reporter = progress(`上传 APK 到 OSS ${basename(artifact.path)}`, artifact.size)
            try {
              await store.put(path, file, { immutable: true, contentType: 'application/vnd.android.package-archive', progress: fraction => reporter?.update(Math.round(fraction * artifact.size)) })
            } catch (error) {
              reporter?.fail()
              throw error
            }
            reporter?.done()
          }
          const verifyReporter = progress(`校验公开下载 ${basename(artifact.path)}`, artifact.size)
          let verification
          try {
            verification = await publicRead(storeUrl(environment.OTA_PUBLIC_BASE_URL, path), { limit: artifact.size, discard: true, onProgress: bytes => verifyReporter?.update(bytes) })
          } catch (error) {
            verifyReporter?.fail()
            throw error
          }
          verifyReporter?.done()
          if (verification.sha256 !== artifact.sha256 || verification.size !== artifact.size) throw new Error('OSS 公开下载 APK 校验失败，不推进索引')
        }
        archive.versions[version] = info
        // 便捷下载别名始终指向已归档的最高版本；重跑旧 tag 不能把线上「最新」降级。
        const newest = Object.keys(archive.versions)
          .filter(name => archive.versions[name].android?.artifacts?.length)
          .sort(compareVersions).at(-1)
        if (newest !== version) {
          if (files.length) log(`已归档更高版本的 APK，跳过 ${LATEST_APK_PATH}`)
        } else if (files.length === 1) {
          latestApk = { file: files[0].file, artifact: files[0].artifact }
        }
      } else {
        const { info } = getInfo(archive, version)
        const add = platformList(options.add)
        const remove = platformList(options.remove)
        if (!add.length && !remove.length) throw new Error('请指定 --add 或 --remove 平台')
        if (add.some(platform => remove.includes(platform))) throw new Error('同一平台不能同时添加和移除')
        // 重新标注 iOS 时按本次渠道重新取链接；未指定渠道则沿用发布标记里已记录的信息。
        const ios = add.includes('ios') ? (channel ? iosMetadata(environment, channel) : info.ios ?? iosMetadata(environment)) : info.ios
        // 鸿蒙链接逐版本不同：显式 --download-url 覆盖，否则沿用标记里这一版记录的链接。
        let harmonyos = info.harmonyos
        if (add.includes('harmonyos')) {
          if (downloadUrl !== undefined) harmonyos = harmonyosMetadata(downloadUrl)
          else if (!harmonyos || !harmonyosReady(harmonyos)) throw new Error('--add harmonyos 需要 --download-url 指定本版本的应用市场链接')
        }
        const target = { ...info, ...(ios ? { ios } : {}), ...(harmonyos ? { harmonyos } : {}) }
        for (const platform of add) checkPlatform(target, platform)
        archive.versions[version] = { ...target, platforms: PLATFORMS.filter(platform => !remove.includes(platform) && (add.includes(platform) || info.platforms.includes(platform))) }
      }
      // 先把平台标记写进各自 tag（真源），再重建三个公开快照。
      if (!dryRun) for (const record of Object.values(archive.versions)) await writePublished(record.tag, { platforms: record.platforms, ios: record.ios, harmonyos: record.harmonyos })
      await commitRelease(store, archive, now, publicRead, environment, dryRun, notes)
      if (dryRun) { log(`预演：${command} ${version}，不写 OSS`); return }
      // 别名放在快照之后：它只是给人工下载的固定入口，客户端更新仍只认平台快照里的带版本路径。
      if (latestApk) {
        const reporter = progress(`更新固定下载入口 ${LATEST_APK_PATH}`, latestApk.artifact.size)
        try {
          await store.put(LATEST_APK_PATH, latestApk.file, { contentType: 'application/vnd.android.package-archive', progress: fraction => reporter?.update(Math.round(fraction * latestApk.artifact.size)) })
        } catch (error) {
          reporter?.fail()
          throw error
        }
        reporter?.done()
        const verification = await publicRead(storeUrl(environment.OTA_PUBLIC_BASE_URL, LATEST_APK_PATH), { limit: latestApk.artifact.size, discard: true })
        if (verification.sha256 !== latestApk.artifact.sha256 || verification.size !== latestApk.artifact.size) throw new Error('OSS 最新 APK 别名校验失败，请重试发布')
      }
      log(`${command} ${version} 完成`)
    }
    return await (dryRun ? mutate() : store.lock(mutate))
  } finally { candidate?.cleanup() }
}

if (isMain(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
      ...['tag', 'version', 'published-platforms', 'add', 'remove', 'ios-channel', 'download-url'].map(key => [key, { type: 'string' }]),
      ...['dry-run', 'help', 'appgallery', 'no-progress'].map(key => [key, { type: 'boolean' }]),
    ]) })
    if (values.help || !positionals.length) {
      console.log('用法：node scripts/publish-mobile-release.mjs <sync|alter-platforms> [--tag vYY.MDD.N | --version YY.MDD.N] [--ios-channel app-store|testflight] [--add harmonyos --download-url https://…] [--appgallery] [--dry-run]\nchangelog 只认 CI 产物，不支持人工编辑；iOS 链接取 OTA_IOS_APP_STORE_URL / OTA_IOS_TESTFLIGHT_URL；鸿蒙应用市场链接逐版本不同，用 --download-url 指定；--appgallery 额外把本 tag 的鸿蒙 .app 上传到应用市场（需要 AGC_APP_ID，以及 AGC_SERVICE_ACCOUNT 服务账号凭证或 AGC_CLIENT_ID + AGC_CLIENT_SECRET），进度条写 stderr，--no-progress 关闭；配置优先取环境变量，其次读 $cwd/.env；示例见 mobile/docs/OTA.md')
    } else {
      if (positionals.length !== 1) throw new Error('只允许一个子命令')
      // 先合并 .env 再取配置：命令行/CI 已设置的同名变量优先。
      const environment = mergeEnvFile()
      const config = ossConfiguration(environment)
      // 公开根以 OSS 配置为准（已规范化末尾斜杠），避免两处填写不一致。
      await publishMobileRelease(positionals[0], values, { store: createOssStore(config), environment: { ...environment, OTA_PUBLIC_BASE_URL: config.publicBase }, progress: createProgress({ enabled: !values['no-progress'] }) })
    }
  } catch (error) {
    // 带上「失败」二字：否则一行裸错误很容易被当成上一条进度日志的尾巴。
    console.error(`✗ 失败：${error.message}`)
    process.exitCode = 1
  }
}
