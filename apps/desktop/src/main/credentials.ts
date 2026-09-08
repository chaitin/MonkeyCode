import { readFileSync } from 'node:fs'
import { safeStorage } from 'electron'
import type { TokenSet } from './oauth'

// 凭证落盘：<profile>/auth.json 里的 tokens 字段。
// 能用系统密钥库时（macOS Keychain / Windows DPAPI / Linux libsecret）用 safeStorage 加密，
// 拿不到时明文存但打标记，文件本身 0600。renderer 和运行时都拿不到这份数据。

export interface SealedTokens {
  cipher: 'safeStorage' | 'none'
  data: string
}

export function sealTokens(tokens: TokenSet): SealedTokens {
  const json = JSON.stringify(tokens)
  if (safeStorage.isEncryptionAvailable()) {
    return { cipher: 'safeStorage', data: safeStorage.encryptString(json).toString('base64') }
  }
  console.warn('[credentials] safeStorage unavailable, storing tokens unencrypted')
  return { cipher: 'none', data: Buffer.from(json, 'utf8').toString('base64') }
}

export function openTokens(sealed: SealedTokens | undefined): TokenSet | null {
  if (!sealed) return null
  try {
    const raw = Buffer.from(sealed.data, 'base64')
    const json = sealed.cipher === 'safeStorage' ? safeStorage.decryptString(raw) : raw.toString('utf8')
    const t = JSON.parse(json) as TokenSet
    return typeof t.accessToken === 'string' && typeof t.refreshToken === 'string' ? t : null
  } catch {
    return null
  }
}

export function sealString(value: string): SealedTokens {
  if (safeStorage.isEncryptionAvailable()) return { cipher: 'safeStorage', data: safeStorage.encryptString(value).toString('base64') }
  return { cipher: 'none', data: Buffer.from(value, 'utf8').toString('base64') }
}

export function openString(sealed: SealedTokens | undefined): string | null {
  if (!sealed) return null
  try {
    const raw = Buffer.from(sealed.data, 'base64')
    return sealed.cipher === 'safeStorage' ? safeStorage.decryptString(raw) : raw.toString('utf8')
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

export function readAuthFile(path: string): AuthFile | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as AuthFile
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('Cannot read profile credentials', { cause: error })
  }
}
