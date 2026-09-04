import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain, shell } from 'electron'
import type { Account, AccountList, AuthStatus, ServerConfig } from '@monkeyai/host-bridge'
import { openTokens, readAuthFile, sealTokens } from './credentials'
import { cancelLogin, discoverEndpoints, loginWithBrowser, refreshTokens, revokeToken, type TokenSet } from './oauth'

// 账号变化后由 runtime.ts 注册的回调让运行时跟随当前账号（避免循环 import）
let onAccountChanged: () => void = () => {}
export function setAccountChangeListener(fn: () => void): void {
  onAccountChanged = fn
}

// 账号与 profile 隔离。
//
//   userData/
//     prefs.json              设备级界面偏好（不隔离）
//     accounts.json           账号索引：登录过的账号、当前账号、上次服务器
//     profiles/<accountId>/   按"服务器 + 用户"隔离的一切：
//       auth.json               登录态：用户、服务器、加密后的 token（见 credentials.ts）
//       runtime/                运行时数据：会话、事件日志、产物索引
//       config/                 团队配置缓存与 ETag
//       skills/                 技能包缓存
//       browser/                内嵌浏览器的 session partition 数据（Electron 由 partition 名决定）
//
// accountId = sha256(server.url + "\n" + user.id) 的前 16 位。
// 退出登录会撤销并删除 token，目录保留；切回一个没有 token 的账号会重新走一遍浏览器登录。
// 删除账号才删目录。

interface AccountsFile extends AccountList {
  lastServer: ServerConfig | null
}

const EMPTY: AccountsFile = { accounts: [], currentId: null, lastServer: null }

const accountsFile = () => join(app.getPath('userData'), 'accounts.json')
export const profilesRoot = () => join(app.getPath('userData'), 'profiles')
export const profileDir = (accountId: string) => join(profilesRoot(), accountId)

export function accountIdFor(server: ServerConfig, userId: string): string {
  return createHash('sha256').update(`${server.url}\n${userId}`).digest('hex').slice(0, 16)
}

function readAccounts(): AccountsFile {
  try {
    return { ...EMPTY, ...(JSON.parse(readFileSync(accountsFile(), 'utf8')) as Partial<AccountsFile>) }
  } catch {
    return EMPTY
  }
}

function writeJsonAtomic(target: string, value: unknown): void {
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}

function writeAccounts(f: AccountsFile): AccountsFile {
  writeJsonAtomic(accountsFile(), f)
  return f
}

function statusOf(f: AccountsFile): AuthStatus {
  const account = f.accounts.find((a) => a.id === f.currentId) ?? null
  return { loggedIn: account !== null, account, lastServer: account?.server ?? f.lastServer }
}

export function currentAccount(): Account | null {
  return statusOf(readAccounts()).account
}

function isValidServer(server: unknown): server is ServerConfig {
  if (!server || typeof server !== 'object') return false
  const s = server as ServerConfig
  if (s.kind !== 'official' && s.kind !== 'private') return false
  try {
    const u = new URL(s.url)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

const ACCOUNT_ID_RE = /^[0-9a-f]{16}$/

const authFile = (accountId: string) => join(profileDir(accountId), 'auth.json')

async function login(server: ServerConfig): Promise<AuthStatus> {
  const normalized: ServerConfig = { kind: server.kind, url: server.url.replace(/\/+$/, '') }
  const { user, tokens } = await loginWithBrowser(normalized.url)
  const id = accountIdFor(normalized, user.id)
  const account: Account = { id, server: normalized, user, lastUsedAt: new Date().toISOString() }

  for (const sub of ['runtime', 'config', 'skills']) mkdirSync(join(profileDir(id), sub), { recursive: true })
  writeJsonAtomic(authFile(id), { loggedIn: true, user, server: normalized, tokens: sealTokens(tokens) })

  const f = readAccounts()
  f.accounts = [account, ...f.accounts.filter((a) => a.id !== id)]
  f.currentId = id
  f.lastServer = normalized
  return statusOf(writeAccounts(f))
}

async function logout(): Promise<AuthStatus> {
  const f = readAccounts()
  const current = f.accounts.find((a) => a.id === f.currentId)
  if (current) {
    const tokens = openTokens(readAuthFile(authFile(current.id))?.tokens)
    // 先把本地凭证删掉再去撤销，撤销失败也不能让用户留在登录态
    writeJsonAtomic(authFile(current.id), { loggedIn: false, user: current.user, server: current.server })
    if (tokens) {
      const endpoints = await discoverEndpoints(current.server.url)
      await Promise.all([revokeToken(endpoints, tokens.refreshToken), revokeToken(endpoints, tokens.accessToken)])
    }
  }
  f.currentId = null
  return statusOf(writeAccounts(f))
}

/**
 * 当前账号的可用 access token：临近过期就用 refresh token 换新并落盘。
 * 拿不到（从未登录、refresh 失效）返回 null，调用方应当引导重新登录。
 */
export async function ensureAccessToken(accountId: string): Promise<string | null> {
  const file = readAuthFile(authFile(accountId))
  const tokens = openTokens(file?.tokens)
  if (!file || !tokens) return null
  if (Date.parse(tokens.expiresAt) - Date.now() > 60_000) return tokens.accessToken
  const server = file.server as ServerConfig
  let fresh: TokenSet
  try {
    fresh = await refreshTokens(await discoverEndpoints(server.url), tokens.refreshToken)
  } catch (err) {
    console.warn('[auth] refresh failed:', (err as Error).message)
    return null
  }
  writeJsonAtomic(authFile(accountId), { ...file, loggedIn: true, tokens: sealTokens(fresh) })
  return fresh.accessToken
}

async function switchAccount(id: string): Promise<AuthStatus> {
  const f = readAccounts()
  const account = f.accounts.find((a) => a.id === id)
  if (!account) throw new Error('unknown account')
  // 退出过登录的账号没有 token，切回去要重新登录（登录的是谁就切到谁）
  if (!openTokens(readAuthFile(authFile(id))?.tokens)) return login(account.server)
  account.lastUsedAt = new Date().toISOString()
  f.currentId = id
  f.lastServer = account.server
  return statusOf(writeAccounts(f))
}

function removeAccount(id: string): AccountList {
  const f = readAccounts()
  f.accounts = f.accounts.filter((a) => a.id !== id)
  if (f.currentId === id) f.currentId = null
  writeAccounts(f)
  rmSync(profileDir(id), { recursive: true, force: true })
  return { accounts: f.accounts, currentId: f.currentId }
}

export function setupAccounts(): void {
  ipcMain.handle('auth:status', () => statusOf(readAccounts()))
  ipcMain.handle('auth:login', async (_event, server: unknown) => {
    if (!isValidServer(server)) throw new Error('invalid server config')
    const r = await login(server)
    onAccountChanged()
    return r
  })
  ipcMain.handle('auth:cancelLogin', () => cancelLogin())
  ipcMain.handle('auth:logout', async () => {
    const r = await logout()
    onAccountChanged()
    return r
  })
  app.on('before-quit', () => cancelLogin())
  ipcMain.handle('accounts:list', () => {
    const f = readAccounts()
    return { accounts: f.accounts, currentId: f.currentId } satisfies AccountList
  })
  ipcMain.handle('accounts:switch', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) throw new Error('invalid account id')
    const r = await switchAccount(id)
    onAccountChanged()
    return r
  })
  ipcMain.handle('accounts:remove', (_event, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) throw new Error('invalid account id')
    const r = removeAccount(id)
    onAccountChanged()
    return r
  })
  ipcMain.handle('shell:openExternal', (_event, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('invalid url')
    return shell.openExternal(url)
  })
}
