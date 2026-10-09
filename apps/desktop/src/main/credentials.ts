/**
 * [INPUT]: 依赖 Electron safeStorage、系统环境和本机 auth.json。
 * [OUTPUT]: 提供数据密钥封装、旧凭据迁移、环境检测及安全存储前置检查。
 * [POS]: 桌面账号与运行时之间的数据密钥边界；OAuth 凭据由 runtime 保管。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { app, safeStorage } from 'electron'
import { CodedError, ErrorCode } from '@monkeyai/protocol'

// main 只保管每个 profile 的数据密钥：系统安全存储加密后放在 auth.json。OAuth token 与网关密钥归运行时（credentials.enc.json）。
// 旧格式在安全存储可用时原子迁移，保留原有数据密钥；旧版本暂存在 auth.json 里、还没交给运行时的 token 一并丢掉。

export interface Sealed {
  cipher: 'safeStorage' | 'none'
  data: string
  version?: 1
}

export function isWsl(): boolean {
  return process.platform === 'linux' && Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP || /microsoft/i.test(release()))
}

/** 必须在 app ready 前调用；WSLg 没有桌面会话时 Chromium 可能选 basic_text，无法使用已安装的 Keyring。 */
export function configureSecureStorage(): void {
  if (!isWsl() || app.commandLine.hasSwitch('password-store')) return
  // 完整桌面会话仍由 Chromium 选择后端，避免把已有 KWallet 凭据切到另一个密钥库。
  if (process.env.XDG_CURRENT_DESKTOP || process.env.DESKTOP_SESSION || process.env.KDE_FULL_SESSION || process.env.GNOME_DESKTOP_SESSION_ID) return
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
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
  if (isWsl()) {
    throw new Error('系统安全存储不可用。请打开托盘菜单中的「安全存储设置」查看安装与解锁步骤。WSL 需要让密钥库与 MonkeyAI 在同一 D-Bus 会话中运行，配置后从托盘退出并重新启动。')
  }
  throw new Error(process.platform === 'linux'
    ? '系统安全存储不可用，请打开托盘菜单中的「安全存储设置」，按指引安装或解锁 GNOME Keyring / KWallet 后重启 MonkeyAI。'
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

/** 旧版本 main 自己登录时存在 auth.json 里的字段；运行时接手登录后不再写，升级后第一次拉起运行时时交接给它，就绪后去掉 */
const LEGACY_KEYS = ['tokens', 'gatewayKey'] as const
type LegacyFields = Partial<Record<(typeof LEGACY_KEYS)[number], Sealed>>

/** 交接给运行时的旧凭据（解开后的 JSON，形状已核过） */
export interface LegacyCredentials {
  tokens?: { accessToken: string; refreshToken: string; expiresAt: string }
  gatewayKey?: Record<string, unknown>
}

function writeJsonAtomic(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function readAuthFile(path: string, migrate = true): AuthFile | null {
  try {
    const file = JSON.parse(readFileSync(path, 'utf8')) as AuthFile & LegacyFields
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
      const sealed = upgraded[key]
      if (!sealed || (sealed.cipher === 'safeStorage' && sealed.version === 1)) continue
      // 旧凭据留着等运行时接手（见 readLegacyCredentials），但不能以明文或旧格式放在盘上；解不开的交接不了，丢掉
      const plaintext = openString(sealed)
      if (plaintext === null) delete upgraded[key]
      else upgraded[key] = sealString(plaintext)
      changed = true
    }
    if (changed) writeJsonAtomic(path, upgraded)
    return upgraded
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // 解密失败的 CodedError 原样抛出；文件损坏或不可读归为 credentials_unreadable
    if (error instanceof CodedError) throw error
    throw new CodedError(ErrorCode.credentialsUnreadable, error)
  }
}

function parseLegacy(sealed: Sealed | undefined): Record<string, unknown> | null {
  const text = openString(sealed)
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * 旧版本 main 自己登录时存在 auth.json 里、还没交给运行时的 token 与网关密钥：升级后第一次拉起运行时时随 init 行交给它，
 * 它封进自己的凭据文件。形状不对的略过；一样都没有就 null
 */
export function readLegacyCredentials(path: string): LegacyCredentials | null {
  let file: LegacyFields
  try { file = JSON.parse(readFileSync(path, 'utf8')) as LegacyFields } catch { return null }
  const out: LegacyCredentials = {}
  const tokens = parseLegacy(file.tokens)
  if (tokens && typeof tokens.accessToken === 'string' && typeof tokens.refreshToken === 'string' && typeof tokens.expiresAt === 'string') {
    out.tokens = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt }
  }
  const gatewayKey = parseLegacy(file.gatewayKey)
  if (gatewayKey && typeof gatewayKey.id === 'string' && typeof gatewayKey.api_key === 'string') out.gatewayKey = gatewayKey
  return out.tokens || out.gatewayKey ? out : null
}

/** 运行时已经接手（就绪）：把旧字段从 auth.json 去掉；没有这些字段就不碰文件 */
export function dropLegacyCredentials(path: string): void {
  let file: Record<string, unknown>
  try { file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> } catch { return }
  if (!LEGACY_KEYS.some(key => key in file)) return
  for (const key of LEGACY_KEYS) delete file[key]
  writeJsonAtomic(path, file)
}
