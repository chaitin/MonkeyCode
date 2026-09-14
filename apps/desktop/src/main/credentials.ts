import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { safeStorage } from 'electron'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import type { TokenSet } from './oauth'

// 凭据只使用系统安全存储；旧格式在安全存储可用时原子迁移，保留原有数据密钥。

export interface SealedTokens {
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

export function sealTokens(tokens: TokenSet): SealedTokens {
  return sealString(JSON.stringify(tokens))
}

export function openTokens(sealed: SealedTokens | undefined): TokenSet | null {
  if (!sealed) return null
  try {
    const json = openString(sealed)
    if (json === null) return null
    const t = JSON.parse(json) as TokenSet
    return typeof t.accessToken === 'string' && typeof t.refreshToken === 'string' ? t : null
  } catch {
    return null
  }
}

export function sealString(value: string): SealedTokens {
  requireSecureStorage()
  return { cipher: 'safeStorage', version: 1, data: safeStorage.encryptString(value).toString('base64') }
}

export function openString(sealed: SealedTokens | undefined): string | null {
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
  tokens?: SealedTokens
  /** 本 profile 的数据密钥（base64 的 32 字节），用于本地 MCP；退出登录不删 */
  dataKey?: SealedTokens
  /** 网关调用密钥的 JSON，由 main 使用 safeStorage 加密，renderer 不可读取。 */
  gatewayKey?: SealedTokens
}

export function readAuthFile(path: string, migrate = true): AuthFile | null {
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as AuthFile
    if (!migrate || !isSecureStorageAvailable()) return file
    const upgraded = { ...file }
    let changed = false
    for (const key of ['tokens', 'dataKey', 'gatewayKey'] as const) {
      const value = file[key]
      if (!value || (value.cipher === 'safeStorage' && value.version === 1)) continue
      const plaintext = openString(value)
      if (plaintext === null) throw new CodedError(ErrorCode.credentialsLocked)
      upgraded[key] = sealString(plaintext)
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
