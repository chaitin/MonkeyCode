import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { safeStorage } from 'electron'
import { CodedError, ErrorCode } from '@monkeyai/protocol'

// main 只保管每个 profile 的数据密钥：系统安全存储加密后放在 auth.json。OAuth token 与网关密钥归运行时（credentials.enc.json）。
// 旧格式在安全存储可用时原子迁移，保留原有数据密钥；旧版本暂存在 auth.json 里、还没交给运行时的 token 一并丢掉。

export interface Sealed {
  cipher: 'safeStorage' | 'none'
  data: string
  version?: 1
}

export function isSecureStorageAvailable(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    return process.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend())
  } catch {
    return false
  }
}

export function requireSecureStorage(): void {
  if (isSecureStorageAvailable()) return
  throw new Error(process.platform === 'linux'
    ? '系统安全存储不可用，请启用并解锁 GNOME Keyring 或 KWallet 后重启 MonkeyAI。'
    : '系统安全存储不可用，请解锁系统钥匙串或凭据存储后重启 MonkeyAI。')
}

export function sealString(value: string): Sealed {
  requireSecureStorage()
  return { cipher: 'safeStorage', version: 1, data: safeStorage.encryptString(value).toString('base64') }
}

export function openString(sealed: Sealed | undefined): string | null {
  if (!sealed || !isSecureStorageAvailable()) return null
  try {
    const raw = Buffer.from(sealed.data, 'base64')
    if (sealed.cipher === 'safeStorage') return safeStorage.decryptString(raw)
    if (sealed.cipher !== 'none' || raw.toString('base64') !== sealed.data) return null
    const value = raw.toString('utf8')
    return Buffer.from(value, 'utf8').equals(raw) ? value : null
  } catch {
    return null
  }
}

export interface AuthFile {
  loggedIn: boolean
  user: unknown
  server: unknown
  /** 本 profile 的数据密钥（base64 的 32 字节）：运行时用它封凭据文件与本机 MCP 配置；退出登录不删 */
  dataKey?: Sealed
}

/** 旧版本 main 暂存在 auth.json 里的字段；运行时接手登录后不再有 */
const LEGACY_KEYS = ['tokens', 'gatewayKey'] as const

export function readAuthFile(path: string, migrate = true): AuthFile | null {
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as AuthFile & Partial<Record<(typeof LEGACY_KEYS)[number], unknown>>
    if (!migrate || !isSecureStorageAvailable()) return file
    const upgraded = { ...file }
    let changed = false
    const value = file.dataKey
    if (value && !(value.cipher === 'safeStorage' && value.version === 1)) {
      const plaintext = openString(value)
      if (plaintext === null) throw new CodedError(ErrorCode.credentialsLocked)
      upgraded.dataKey = sealString(plaintext)
      changed = true
    }
    for (const key of LEGACY_KEYS) {
      if (!(key in upgraded)) continue
      // 这份 token 从没交给过运行时（登录后它一直没起来），运行时现在自己登录，旧副本作废
      delete upgraded[key]
      changed = true
    }
    if (changed) {
      const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        writeFileSync(temporary, JSON.stringify(upgraded, null, 2), { mode: 0o600, flag: 'wx' })
        renameSync(temporary, path)
      } finally {
        rmSync(temporary, { force: true })
      }
    }
    return upgraded
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // 解密失败的 CodedError 原样抛出；文件损坏或不可读归为 credentials_unreadable
    if (error instanceof CodedError) throw error
    throw new CodedError(ErrorCode.credentialsUnreadable, error)
  }
}
