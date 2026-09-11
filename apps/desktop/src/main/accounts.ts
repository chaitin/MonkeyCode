import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { app, ipcMain, shell } from 'electron'
import type { Account, AccountList, AuthStatus, ServerConfig } from '@monkeyai/host-bridge'
import { isAccountId, resolveAccountId } from '@monkeyai/host-bridge'
import type { GatewayKey } from '@monkeyai/protocol'
import { openString, openTokens, readAuthFile, requireSecureStorage, sealString, sealTokens } from './credentials'
import { cancelLogin, discoverEndpoints, loginWithBrowser, refreshTokens, revokeToken, type TokenSet } from './oauth'

// 账号变化后由 runtime.ts 注册的回调让运行时跟随当前账号（避免循环 import）
let onAccountChanged: () => void = () => {}
export function setAccountChangeListener(fn: () => void): void {
  onAccountChanged = fn
}
const accountObservers = new Set<() => void>()
export function addAccountChangeListener(fn: () => void): () => void {
  accountObservers.add(fn)
  return () => { accountObservers.delete(fn) }
}
function notifyAccountChanged(): void {
  onAccountChanged()
  for (const observer of accountObservers) observer()
}
let beforeAccountRemoval: (accountId: string) => Promise<void> = async () => {}
export function setBeforeAccountRemoval(fn: typeof beforeAccountRemoval): void { beforeAccountRemoval = fn }
// 更换地址并覆写同一 profile 的凭证前停止旧 runtime，避免新 token 被旧连接使用。
let beforeAccountUpdate: (accountId: string) => Promise<void> = async () => {}
export function setBeforeAccountUpdate(fn: (accountId: string) => Promise<void>): void {
  beforeAccountUpdate = fn
}
// 退出登录前的钩子：运行时撤销这台设备的调用密钥（要在本地 token 删掉之前做，它还需要 access token）
let beforeLogout: () => Promise<void> = async () => {}
export function setLogoutHook(fn: () => Promise<void>): void {
  beforeLogout = fn
}

// 账号与 profile 隔离。
//
//   userData/
//     prefs.json              设备级界面偏好（不隔离）
//     accounts.json           账号索引：登录过的账号、当前账号、上次服务器
//     profiles/<accountId>/   每个稳定账号独立的本机数据：
//       auth.json               登录态：用户、服务器、加密后的 token（见 credentials.ts）
//       runtime/                运行时数据：会话、事件日志、产物索引
//       prefs.json              默认模型 ID、本机目录和规则
//       mcp.enc.json            本机 MCP 配置密文
//       packages/               服务端技能包缓存
//   Partitions/                Electron 内置浏览器分区，按稳定账号 ID 隔离
//
// 新账号 accountId = user.id；已有账号复用原 ID。服务器地址更新不改变 profile。
// 退出登录会撤销并删除 token，目录保留；切回一个没有 token 的账号会重新走一遍浏览器登录。
// 删除账号才删目录。

interface AccountsFile extends AccountList {
  lastServer: ServerConfig | null
}

const EMPTY: AccountsFile = { accounts: [], currentId: null, lastServer: null }

const accountsFile = () => join(app.getPath('userData'), 'accounts.json')
export const profilesRoot = () => join(app.getPath('userData'), 'profiles')
export function profileDir(accountId: string): string {
  if (!isAccountId(accountId)) throw new Error('invalid account id')
  return join(profilesRoot(), accountId)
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

const authFile = (accountId: string) => join(profileDir(accountId), 'auth.json')

let pendingLogin: AbortController | null = null
function cancelAccountLogin(): void {
  pendingLogin?.abort(new Error('登录已取消'))
  cancelLogin()
}

async function login(server: ServerConfig): Promise<AuthStatus> {
  cancelAccountLogin()
  requireSecureStorage()
  const attempt = new AbortController()
  pendingLogin = attempt
  try {
    return await completeLogin(server, attempt.signal)
  } finally {
    if (pendingLogin === attempt) pendingLogin = null
  }
}

async function completeLogin(server: ServerConfig, signal: AbortSignal): Promise<AuthStatus> {
  const normalized: ServerConfig = { kind: server.kind, url: server.url.replace(/\/+$/, '') }
  const { user, tokens } = await loginWithBrowser(normalized.url, signal)
  signal.throwIfAborted()
  const before = readAccounts()
  const id = resolveAccountId(before.accounts, user.id, before.currentId)
  const account: Account = { id, server: normalized, user, lastUsedAt: new Date().toISOString() }

  const existing = before.accounts.find(account => account.id === id)
  if (existing && existing.server.url !== normalized.url) {
    await beforeAccountUpdate(id)
    if (signal.aborted) notifyAccountChanged()
  }
  signal.throwIfAborted()
  for (const sub of ['runtime', 'packages']) mkdirSync(join(profileDir(id), sub), { recursive: true })
  // dataKey 保护已有本机数据；网关凭据不能自动带到更换后的地址。
  const previous = readAuthFile(authFile(id))
  const { gatewayKey, ...saved } = previous ?? {}
  const sameServer = (previous?.server as ServerConfig | undefined)?.url === normalized.url
  writeJsonAtomic(authFile(id), { ...saved, ...(sameServer && gatewayKey ? { gatewayKey } : {}), loggedIn: true, user, server: normalized, tokens: sealTokens(tokens) })
  tokenRequests.delete(id)

  const f = readAccounts()
  f.accounts = [account, ...f.accounts.filter((a) => a.id !== id)]
  f.currentId = id
  f.lastServer = normalized
  return statusOf(writeAccounts(f))
}

async function logout(): Promise<AuthStatus> {
  cancelAccountLogin()
  const f = readAccounts()
  const current = f.accounts.find((a) => a.id === f.currentId)
  if (current) {
    await beforeLogout().catch(() => {})
    const file = readAuthFile(authFile(current.id), false)
    const tokens = openTokens(file?.tokens)
    // 先把本地凭证删掉再去撤销，撤销失败也不能让用户留在登录态；dataKey 保留，数据还要能解
    writeJsonAtomic(authFile(current.id), { ...(file?.dataKey ? { dataKey: file.dataKey } : {}), loggedIn: false, user: current.user, server: current.server })
    if (tokens) {
      const endpoints = await discoverEndpoints(current.server.url)
      await Promise.all([revokeToken(endpoints, tokens.refreshToken), revokeToken(endpoints, tokens.accessToken)])
    }
  }
  f.currentId = null
  return statusOf(writeAccounts(f))
}

/** 本 profile 的数据密钥：没有就生成，safeStorage 加密后存在 auth.json；只在启动运行时时解开一次交给它 */
export function getDataKey(accountId: string): string {
  requireSecureStorage()
  const file = readAuthFile(authFile(accountId)) ?? { loggedIn: false, user: null, server: null }
  const existing = openString(file.dataKey)
  if (existing) return existing
  if (file.dataKey) throw new Error('Cannot unlock the profile data key')
  const key = randomBytes(32).toString('base64')
  writeJsonAtomic(authFile(accountId), { ...file, dataKey: sealString(key) })
  return key
}

export function getGatewayKey(accountId: string): GatewayKey | null {
  const sealed = readAuthFile(authFile(accountId))?.gatewayKey
  if (!sealed) return null
  const raw = openString(sealed)
  if (raw === null) throw new Error('Cannot unlock the gateway credential')
  return JSON.parse(raw) as GatewayKey
}

export function saveGatewayKey(accountId: string, key: GatewayKey | null): void {
  const file = readAuthFile(authFile(accountId))
  if (!file) throw new Error('Profile is no longer available')
  if (key && !file.loggedIn) throw new Error('Account is signed out')
  const { gatewayKey: _previous, ...rest } = file
  writeJsonAtomic(authFile(accountId), { ...rest, ...(key ? { gatewayKey: sealString(JSON.stringify(key)) } : {}) })
}

/**
 * 当前账号的可用 access token：临近过期就用 refresh token 换新并落盘。
 * 拿不到（从未登录、refresh 失效）返回 null，调用方应当引导重新登录。
 */
const tokenRequests = new Map<string, Promise<string | null>>()
export function ensureAccessToken(accountId: string): Promise<string | null> {
  const running = tokenRequests.get(accountId)
  if (running) return running
  const request = refreshAccessToken(accountId).finally(() => {
    if (tokenRequests.get(accountId) === request) tokenRequests.delete(accountId)
  })
  tokenRequests.set(accountId, request)
  return request
}

async function refreshAccessToken(accountId: string): Promise<string | null> {
  const file = readAuthFile(authFile(accountId))
  const tokens = openTokens(file?.tokens)
  if (!file?.loggedIn || !tokens) return null
  if (Date.parse(tokens.expiresAt) - Date.now() > 60_000) return tokens.accessToken
  const server = file.server as ServerConfig
  let fresh: TokenSet
  try {
    fresh = await refreshTokens(await discoverEndpoints(server.url), tokens.refreshToken)
  } catch (err) {
    console.warn('[auth] refresh failed:', (err as Error).message)
    return null
  }
  // 网络请求期间 main 可能保存过网关密钥或已退出；不能用旧快照覆盖。
  const latest = readAuthFile(authFile(accountId))
  if (!latest?.loggedIn || latest.tokens?.data !== file.tokens?.data || (latest.server as ServerConfig).url !== server.url) return null
  writeJsonAtomic(authFile(accountId), { ...latest, tokens: sealTokens(fresh) })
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
  if (!f.accounts.some(account => account.id === id)) throw new Error('unknown account')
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
    notifyAccountChanged()
    return r
  })
  ipcMain.handle('auth:cancelLogin', () => cancelAccountLogin())
  ipcMain.handle('auth:logout', async () => {
    const r = await logout()
    notifyAccountChanged()
    return r
  })
  app.on('before-quit', () => cancelAccountLogin())
  ipcMain.handle('accounts:list', () => {
    const f = readAccounts()
    return { accounts: f.accounts, currentId: f.currentId } satisfies AccountList
  })
  ipcMain.handle('accounts:switch', async (_event, id: unknown) => {
    if (!isAccountId(id)) throw new Error('invalid account id')
    const r = await switchAccount(id)
    notifyAccountChanged()
    return r
  })
  ipcMain.handle('accounts:remove', async (_event, id: unknown) => {
    if (!isAccountId(id)) throw new Error('invalid account id')
    if (!readAccounts().accounts.some(account => account.id === id)) throw new Error('unknown account')
    await beforeAccountUpdate(id)
    await beforeAccountRemoval(id)
    const r = removeAccount(id)
    notifyAccountChanged()
    return r
  })
  ipcMain.handle('shell:openExternal', (_event, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('invalid url')
    return shell.openExternal(url)
  })
  ipcMain.handle('shell:revealInFolder', (_event, target: unknown) => {
    if (typeof target !== 'string' || !isAbsolute(target)) throw new Error('invalid path')
    shell.showItemInFolder(target)
  })
}
