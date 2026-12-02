/**
 * [INPUT]: 依赖 Chrome 档案文件、Cookie 解密与调用时加载的 node:sqlite；Windows 密钥由宿主解开。
 * [OUTPUT]: 列出可选档案，按确认的档案和网站只读导入；不跨档案回退、不复制整库。
 * [POS]: 主进程 Chrome 登录态导入边界；模块加载不要求宿主提供 SQLite。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { createDecipheriv, createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import type { ChromeProfileOffer } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const CHROME_EPOCH_OFFSET = 11_644_473_600

export interface ImportedCookie {
  url: string
  name: string
  value: string
  domain?: string
  path: string
  secure: boolean
  httpOnly: boolean
  expirationDate?: number
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
}

/** 解开 Windows 上被 DPAPI 保护的密钥；由宿主注入随包程序（main/dpapi.ts），本模块不碰系统 API */
export type WindowsKeyDecryptor = (encrypted: Buffer) => Promise<Buffer>

export interface ChromeImportOptions {
  /** Chrome 的用户数据目录；缺省按平台找（chromeUserDataDir） */
  root?: string
  /** 只有 Windows 的 Local State 会用到：os_crypt.encrypted_key 带 DPAPI 前缀时用它解开 */
  decryptWindowsKey?: WindowsKeyDecryptor
}

export function chromeUserDataDir(): string | undefined {
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  const candidates = process.platform === 'darwin'
    ? [join(homedir(), 'Library/Application Support/Google/Chrome')]
    : process.platform === 'win32'
      ? [join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/User Data')]
      : [join(config, 'google-chrome'), join(config, 'chromium')]
  return candidates.find(dir => existsSync(join(dir, 'Local State')))
}

function listedProfiles(root: string) {
  const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { profile?: { last_used?: unknown; info_cache?: Record<string, { name?: string }> } }
  const cache = state.profile?.info_cache ?? {}
  const last = state.profile?.last_used === undefined ? 'Default' : state.profile.last_used
  const directories = new Set([last, ...Object.keys(cache)])
  const canonical = realpathSync(root)
  return [...directories].flatMap(directory => {
    if (typeof directory !== 'string' || !/^(?:Default|Profile [0-9]+)$/.test(directory)) return []
    const path = join(canonical, directory)
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat?.isDirectory() || realpathSync(path) !== path) return []
    const name = cache[directory]?.name || directory
    // 界面只持有不透明标识；同目录被删后重建也不能接续旧确认。
    const id = createHash('sha256').update(JSON.stringify([path, stat.dev, stat.ino, stat.birthtimeMs, name])).digest('hex')
    return [{ id, name, directory, path }]
  })
}

export function chromeProfileSummary(root = chromeUserDataDir()): ChromeProfileOffer {
  const profiles = root ? listedProfiles(root) : []
  return { profiles: profiles.map(({ id, name, directory }) => ({ id, name: profiles.some(p => p.id !== id && p.name === name) ? name + ' (' + directory + ')' : name })) }
}

/** 只读取网页访问索引；不打开登录数据库，也不请求系统密钥。 */
export function readProfileHistory(profileId: string, root = chromeUserDataDir()) {
  const profile = root && listedProfiles(root).find(profile => profile.id === profileId)
  if (!profile) throw new Error(ErrorCode.chromeImportUnavailable)
  const file = join(profile.path, 'History')
  if (!existsSync(file)) return []
  if (realpathSync(file) !== file) throw new Error(ErrorCode.chromeImportUnavailable)
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare("SELECT url, substr(title,1,256) AS title, last_visit_time / 1000 AS visited FROM urls WHERE hidden=0 AND length(url)<=4096 AND (url LIKE 'https://%' OR url LIKE 'http://%') ORDER BY last_visit_time DESC LIMIT 1000").all().flatMap(row => {
      try {
        const url = new URL(String(row.url))
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return []
        return [{url: url.href, title: String(row.title || url.hostname), visited: Number(row.visited) - CHROME_EPOCH_OFFSET * 1000}]
      } catch { return [] }
    })
  } finally { db.close() }
}

export function hostKeys(hostname: string): string[] {
  const labels = hostname.split('.').filter(Boolean)
  const keys = new Set<string>([hostname, `.${hostname}`])
  for (let index = 1; index < labels.length - 1; index++) keys.add(`.${labels.slice(index).join('.')}`)
  return [...keys]
}

export function decryptCookieValue(key: Buffer, encrypted: Buffer, hostKey?: string, schemaVersion = 0): string | undefined {
  if (encrypted.length <= 3 || !['v10', 'v11'].includes(encrypted.subarray(0, 3).toString())) return undefined
  try {
    let decrypted: Buffer | undefined
    if (key.length === 16) {
      const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
      decrypted = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()])
    }
    if (key.length === 32 && encrypted.length > 3 + 12 + 16) {
      const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(3, 15))
      const body = encrypted.subarray(15)
      decipher.setAuthTag(body.subarray(-16))
      decrypted = Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()])
    }
    if (!decrypted) return undefined
    if (hostKey && decrypted.length > 32) {
      const expected = createHash('sha256').update(hostKey).digest()
      const hasHostDigest = timingSafeEqual(decrypted.subarray(0, 32), expected)
      if (hasHostDigest) decrypted = decrypted.subarray(32)
      else if (schemaVersion >= 24) return undefined
    }
    const value = decrypted.toString('utf8')
    return value || undefined
  } catch { /* macOS legacy CBC differs from Windows/Linux GCM */ }
  return undefined
}

export async function readChromeCookies(pageUrl: string, profileId: string, options: ChromeImportOptions = {}) {
  const root = options.root ?? chromeUserDataDir()
  const page = new URL(pageUrl)
  if (!root || !/^https?:$/.test(page.protocol)) return null
  const profile = listedProfiles(root).find(item => item.id === profileId)
  if (!profile) return null
  const source = cookieStore(profile.path)
  if (!source) return { cookies: [], skipped: 0 }
  const key = await chromeEncryptionKey(root, options.decryptWindowsKey)
  if (!listedProfiles(root).some(item => item.id === profileId)) return null
  if (realpathSync(source) !== source) throw new Error(ErrorCode.chromeImportUnavailable)
  return readProfileCookies(page, key, source)
}

export function readProfileCookies(page: URL, key: Buffer, source: string) {
  // 直接只读查询；被 Chrome 或设备策略锁定时报告失败，不复制整库或绕过锁。
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    let schemaVersion = 0
    try {
      schemaVersion = Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: unknown } | undefined)?.value ?? 0)
    } catch { /* Newer Chrome stores may omit the legacy metadata table. */ }
    const keys = hostKeys(page.hostname)
    const placeholders = keys.map(() => '?').join(', ')
    // Electron cookies.set 无法保留 CHIPS 的分区键，必须跳过分区 Cookie，不能降级成普通 Cookie。
    const columns = db.prepare('PRAGMA table_info(cookies)').all() as unknown as { name: string }[]
    const unpartitioned = columns.some(column => column.name === 'top_frame_site_key') ? " AND top_frame_site_key = ''" : ''
    const rows = db.prepare(`SELECT host_key, name, value, encrypted_value, path, CAST(expires_utc / 1000000 AS INTEGER) AS expires_seconds, is_secure, is_httponly, samesite FROM cookies WHERE host_key IN (${placeholders})${unpartitioned}`).all(...keys) as unknown as CookieRow[]
    const eligible = rows.filter(row => !row.expires_seconds || row.expires_seconds - CHROME_EPOCH_OFFSET > Date.now() / 1000)
    const cookies = eligible.flatMap(row => toCookie(page, key, row, schemaVersion))
    return { cookies, skipped: eligible.length - cookies.length }
  } finally { db.close() }
}

function cookieStore(profile: string): string | undefined {
  return [join(profile, 'Network', 'Cookies'), join(profile, 'Cookies')].find(path => statSync(path, { throwIfNoEntry: false })?.isFile())
}

async function chromeEncryptionKey(root: string, decryptWindows?: WindowsKeyDecryptor): Promise<Buffer> {
  const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { os_crypt?: { encrypted_key?: string } }
  const encrypted = state.os_crypt?.encrypted_key
  if (encrypted) {
    const raw = Buffer.from(encrypted, 'base64')
    if (raw.subarray(0, 5).toString() === 'DPAPI') {
      // DPAPI 是 Windows 的接口，解开它要调系统 API；宿主把随包的 monkeyai-dpapi 注进来（main/dpapi.ts）。
      if (!decryptWindows) throw new Error('reading a DPAPI-protected Chrome key needs the bundled decryptor')
      return decryptWindows(raw.subarray(5))
    }
    if (raw.subarray(0, 3).toString() === 'v10') return raw.subarray(3)
  }
  const safeStorage = process.platform === 'darwin'
    ? (await execFileAsync('security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage', '-a', 'Chrome'])).stdout.trim()
    : (await execFileAsync('secret-tool', ['lookup', 'application', 'chrome'])).stdout.trim()
  return pbkdf2Sync(safeStorage, 'saltysalt', 1003, process.platform === 'darwin' ? 16 : 32, 'sha1')
}

interface CookieRow {
  host_key: string
  name: string
  value: string
  encrypted_value: Uint8Array
  path: string
  expires_seconds: number
  is_secure: number
  is_httponly: number
  samesite: number
}

function toCookie(page: URL, key: Buffer, row: CookieRow, schemaVersion: number): ImportedCookie[] {
  const value = row.value || decryptCookieValue(key, Buffer.from(row.encrypted_value), row.host_key, schemaVersion)
  if (!value) return []
  const expirationDate = row.expires_seconds > 0 ? row.expires_seconds - CHROME_EPOCH_OFFSET : undefined
  if (expirationDate !== undefined && expirationDate <= Date.now() / 1000) return []
  return [{
    url: `${row.is_secure ? 'https:' : page.protocol}//${row.host_key.replace(/^\./, '')}${row.path || '/'}`,
    name: row.name,
    value,
    domain: row.host_key.startsWith('.') ? row.host_key : undefined,
    path: row.path || '/',
    secure: Boolean(row.is_secure),
    httpOnly: Boolean(row.is_httponly),
    expirationDate: expirationDate && expirationDate > 0 ? expirationDate : undefined,
    sameSite: row.samesite === 2 ? 'strict' : row.samesite === 1 ? 'lax' : row.samesite === 0 ? 'no_restriction' : 'unspecified',
  }]
}
