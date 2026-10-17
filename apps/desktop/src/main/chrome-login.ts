/**
 * [INPUT]: 依赖 Chrome 档案文件、Cookie 解密与调用时加载的 node:sqlite；Windows 密钥由宿主解开。
 * [OUTPUT]: 提供最近档案摘要、Cookie 读取与解密；不跨档案回退。
 * [POS]: 主进程 Chrome 登录态导入边界；模块加载不要求宿主提供 SQLite。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { createDecipheriv, createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const CHROME_EPOCH_OFFSET = 11_644_473_600

export interface ChromeProfileOffer {
  available: boolean
  name?: string
}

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

export function chromeProfileSummary(root = chromeUserDataDir()): ChromeProfileOffer {
  if (!root) return { available: false }
  const profile = selectedProfile(root)
  return profile ? { available: true, name: profile.name } : { available: false }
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

export async function readChromeCookies(pageUrl: string, options: ChromeImportOptions = {}): Promise<ImportedCookie[]> {
  const root = options.root ?? chromeUserDataDir()
  if (!root || !['darwin', 'win32', 'linux'].includes(process.platform)) return []
  const page = new URL(pageUrl)
  if (page.protocol !== 'https:' && page.protocol !== 'http:') return []
  const profile = selectedProfile(root)
  if (!profile) return []
  const source = cookieStore(root, profile.directory)
  if (!source) return []
  const key = await chromeEncryptionKey(root, options.decryptWindowsKey)
  return readProfileCookies(page, key, source)
}

function selectedProfile(root: string): { directory: string; name: string } | undefined {
  try {
    const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { profile?: { last_used?: unknown; info_cache?: Record<string, { name?: string }> } }
    // Cookie 数量不能代表用户身份；只读最近使用的档案，失败也不能静默切换到其他账号。
    const directory = state.profile?.last_used === undefined ? 'Default' : state.profile.last_used
    if (typeof directory !== 'string' || !directory || directory === '.' || directory === '..' || /[\/\\:\0]/.test(directory)) return undefined
    return { directory, name: state.profile?.info_cache?.[directory]?.name || 'Chrome' }
  } catch { return undefined }
}

export function readProfileCookies(page: URL, key: Buffer, source: string): ImportedCookie[] {
  const temp = mkdtempSync(join(tmpdir(), 'chrome-cookies-'))
  let db: SQLiteDatabase | undefined
  try {
    // 保留同步读取契约；只有实际导入 Cookie 时才要求宿主提供 SQLite。
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
    copyFileSync(source, join(temp, 'Cookies'))
    for (const suffix of ['-wal', '-shm']) if (existsSync(source + suffix)) copyFileSync(source + suffix, join(temp, 'Cookies' + suffix))
    db = new DatabaseSync(join(temp, 'Cookies'), { readOnly: true })
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cookies'").get()) return []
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
    return rows.flatMap(row => toCookie(page, key, row, schemaVersion))
  } catch { return [] }
  finally {
    db?.close()
    rmSync(temp, { recursive: true, force: true })
  }
}

function cookieStore(root: string, profile: string): string | undefined {
  return [join(root, profile, 'Network', 'Cookies'), join(root, profile, 'Cookies')].find(existsSync)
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
