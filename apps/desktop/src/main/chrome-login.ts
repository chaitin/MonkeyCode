import { execFile } from 'node:child_process'
import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
  try {
    const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { profile?: { info_cache?: Record<string, { name?: string }> } }
    const cache = state.profile?.info_cache ?? {}
    const name = cache.Default?.name || Object.values(cache).find(profile => profile.name)?.name || 'Chrome'
    return { available: true, name }
  } catch {
    return { available: true, name: 'Chrome' }
  }
}

export function hostKeys(hostname: string): string[] {
  const labels = hostname.split('.').filter(Boolean)
  const keys = new Set<string>([hostname])
  for (let index = 1; index < labels.length - 1; index++) keys.add(`.${labels.slice(index).join('.')}`)
  return [...keys]
}

export function decryptCookieValue(key: Buffer, encrypted: Buffer): string | undefined {
  if (encrypted.length <= 3 || !['v10', 'v11', 'v20'].includes(encrypted.subarray(0, 3).toString())) return undefined
  try {
    if (key.length === 16) {
      const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
      const value = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]).toString('utf8')
      return value || undefined
    }
    if (key.length === 32 && encrypted.length > 3 + 12 + 16) {
      const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(3, 15))
      const body = encrypted.subarray(15)
      decipher.setAuthTag(body.subarray(-16))
      const value = Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]).toString('utf8')
      return value || undefined
    }
  } catch { /* macOS legacy CBC differs from Windows/Linux GCM */ }
  return undefined
}

export async function readChromeCookies(pageUrl: string, root = chromeUserDataDir()): Promise<ImportedCookie[]> {
  if (!root || !['darwin', 'win32', 'linux'].includes(process.platform)) return []
  const page = new URL(pageUrl)
  if (page.protocol !== 'https:' && page.protocol !== 'http:') return []
  const profile = lastUsedProfile(root)
  const source = join(root, profile, 'Cookies')
  if (!existsSync(source)) return []
  const key = await chromeEncryptionKey(root)
  const temp = mkdtempSync(join(tmpdir(), 'chrome-cookies-'))
  try {
    copyFileSync(source, join(temp, 'Cookies'))
    for (const suffix of ['-wal', '-shm']) if (existsSync(source + suffix)) copyFileSync(source + suffix, join(temp, 'Cookies' + suffix))
    const db = new DatabaseSync(join(temp, 'Cookies'), { readOnly: true })
    const keys = hostKeys(page.hostname)
    const placeholders = keys.map(() => '?').join(', ')
    const rows = db.prepare(`SELECT host_key, name, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies WHERE host_key IN (${placeholders})`).all(...keys) as unknown as CookieRow[]
    db.close()
    return rows.flatMap(row => toCookie(page, key, row))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function lastUsedProfile(root: string): string {
  try {
    const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { profile?: { last_used?: string } }
    const name = state.profile?.last_used
    if (name && existsSync(join(root, name, 'Cookies'))) return name
  } catch { /* 用默认 Profile */ }
  return 'Default'
}

async function chromeEncryptionKey(root: string): Promise<Buffer> {
  const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as { os_crypt?: { encrypted_key?: string } }
  const encrypted = state.os_crypt?.encrypted_key
  if (encrypted) {
    const raw = Buffer.from(encrypted, 'base64')
    if (raw.subarray(0, 5).toString() === 'DPAPI') return decryptWindowsKey(raw.subarray(5))
    if (raw.subarray(0, 3).toString() === 'v10') return raw.subarray(3)
  }
  const safeStorage = process.platform === 'darwin'
    ? (await execFileAsync('security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage', '-a', 'Chrome'])).stdout.trim()
    : (await execFileAsync('secret-tool', ['lookup', 'application', 'chrome'])).stdout.trim()
  return pbkdf2Sync(safeStorage, 'saltysalt', 1003, process.platform === 'darwin' ? 16 : 32, 'sha1')
}

async function decryptWindowsKey(encrypted: Buffer): Promise<Buffer> {
  const script = '$b=[Convert]::FromBase64String($env:MONKEYAI_DPAPI); $u=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($u)'
  const env = { ...process.env, MONKEYAI_DPAPI: encrypted.toString('base64') }
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env })
  return Buffer.from(stdout.trim(), 'base64')
}

interface CookieRow {
  host_key: string
  name: string
  encrypted_value: Uint8Array
  path: string
  expires_utc: number
  is_secure: number
  is_httponly: number
  samesite: number
}

function toCookie(page: URL, key: Buffer, row: CookieRow): ImportedCookie[] {
  const value = decryptCookieValue(key, Buffer.from(row.encrypted_value))
  if (!value) return []
  const expirationDate = row.expires_utc > 0 ? row.expires_utc / 1_000_000 - CHROME_EPOCH_OFFSET : undefined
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
