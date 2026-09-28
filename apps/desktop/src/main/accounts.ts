import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { app, shell } from 'electron'
import type { Account, AccountList, AuthStatus, ServerConfig } from '@monkeyai/host-bridge'
import { isAccountId, resolveAccountId } from '@monkeyai/host-bridge'
import type { GatewayKey } from '@monkeyai/protocol'
import { openString, openTokens, readAuthFile, requireSecureStorage, sealString, sealTokens, type AuthFile } from './credentials'
import { flag, handle, none, text } from './ipc'
import { cancelLogin, discoverEndpoints, loginWithBrowser, refreshTokens, revokeToken, type OAuthError, type TokenSet } from './oauth'
import { CodedError, ErrorCode, errorCode } from '@monkeyai/protocol'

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
// 移除账号前的钩子：收掉它的原生视图和终端；deleteData 为真时连内嵌浏览器数据一起清
let beforeAccountRemoval: (accountId: string, deleteData: boolean) => Promise<void> = async () => {}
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
//       drafts.json             各输入框里没发出去的文字和附件
//       mcp.enc.json            本机 MCP 配置密文
//       packages/               服务端技能包缓存
//   Partitions/                Electron 内置浏览器分区，按稳定账号 ID 隔离
//
// 新账号 accountId = user.id；已有账号复用原 ID。服务器地址更新不改变 profile。
// 退出登录会撤销并删除 token，目录保留；切回一个没有 token 的账号会重新走一遍浏览器登录。
// 删除账号才删目录。
//
// 账号索引与各账号的登录态常驻内存：所有写入都经这里的函数并同步内存，只有启动和显式 reload 才读盘。
// 终端每个按键都要确认当前账号仍在登录态，不能每次都去读文件。

// 落盘的是 Account。AccountList 里的 loggedIn 是按内存登录态现算的视图字段，存下来会变陈旧。
interface AccountsFile {
  accounts: Account[]
  currentId: string | null
  lastServer: ServerConfig | null
}

const EMPTY: AccountsFile = { accounts: [], currentId: null, lastServer: null }

const accountsFile = () => join(app.getPath('userData'), 'accounts.json')
export const profilesRoot = () => join(app.getPath('userData'), 'profiles')
export function profileDir(accountId: string): string {
  if (!isAccountId(accountId)) throw new Error(ErrorCode.invalidAccountId)
  return join(profilesRoot(), accountId)
}

let index: AccountsFile | null = null
const authCache = new Map<string, AuthFile | null>()

function readAccountsFile(): AccountsFile {
  try {
    return { ...EMPTY, ...(JSON.parse(readFileSync(accountsFile(), 'utf8')) as Partial<AccountsFile>) }
  } catch {
    return { ...EMPTY }
  }
}

function accountsState(): AccountsFile {
  return (index ??= readAccountsFile())
}

/** 重新从磁盘读取索引与登录态：启动时调用，测试里也用它 */
export function reloadAccounts(): void {
  index = readAccountsFile()
  authCache.clear()
}

function writeJsonAtomic(target: string, value: unknown): void {
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}

function writeAccounts(f: AccountsFile): AccountsFile {
  writeJsonAtomic(accountsFile(), f)
  index = f
  return f
}

const authFile = (accountId: string) => join(profileDir(accountId), 'auth.json')

/** 登录态默认取内存；migrate 为 true 时重新读盘并升级旧格式凭据，只在启动和登录时这么做 */
function readAuth(accountId: string, migrate = false): AuthFile | null {
  if (!migrate && authCache.has(accountId)) return authCache.get(accountId) ?? null
  const file = readAuthFile(authFile(accountId), migrate)
  authCache.set(accountId, file)
  return file
}

function writeAuth(accountId: string, file: AuthFile): void {
  writeJsonAtomic(authFile(accountId), file)
  authCache.set(accountId, file)
}

function statusOf(f: AccountsFile): AuthStatus {
  const account = f.accounts.find((a) => a.id === f.currentId) ?? null
  return { loggedIn: account !== null, account, lastServer: account?.server ?? f.lastServer }
}

/** 给前端的账号列表：补上每个账号本机还有没有凭证，没有的切回去要重新登录 */
function accountList(f: AccountsFile): AccountList {
  return { accounts: f.accounts.map((a) => ({ ...a, loggedIn: isLoggedIn(a.id) })), currentId: f.currentId }
}

export function currentAccount(): Account | null {
  return statusOf(accountsState()).account
}

/** 该账号是否处于登录态；只看内存，热路径可用 */
export function isLoggedIn(accountId: string): boolean {
  return readAuth(accountId)?.loggedIn === true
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

/** 登录失败跨 IPC 只传 message：取消与超时换成错误码，其它 OAuth 错误保留可读原因给用户看 */
function loginFailure(error: unknown): Error {
  if (errorCode(error) === ErrorCode.loginCancelled) return error as Error
  // 按 name 而不是 instanceof 识别 OAuthError：测试替身与不同模块实例产生的错误也要能认出
  const oauth = error instanceof Error && error.name === 'OAuthError' ? (error as OAuthError).code : null
  if (oauth === 'cancelled') return new CodedError(ErrorCode.loginCancelled, error)
  if (oauth === 'timeout') return new CodedError(ErrorCode.loginTimeout, error)
  return error instanceof Error ? error : new Error(String(error))
}

let pendingLogin: AbortController | null = null
function cancelAccountLogin(): void {
  pendingLogin?.abort(new CodedError(ErrorCode.loginCancelled))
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
  const before = accountsState()
  const id = resolveAccountId(before.accounts, user.id, before.currentId)
  const account: Account = { id, server: normalized, user, lastUsedAt: new Date().toISOString() }

  const existing = before.accounts.find(account => account.id === id)
  if (existing && existing.server.url !== normalized.url) {
    await beforeAccountUpdate(id)
    if (signal.aborted) notifyAccountChanged()
  }
  signal.throwIfAborted()
  for (const sub of ['runtime', 'packages']) mkdirSync(join(profileDir(id), sub), { recursive: true })
  // dataKey 保护已有本机数据；网关凭据不能自动带到更换后的地址。登录时重新读盘并迁移旧格式。
  const previous = readAuth(id, true)
  const { gatewayKey, ...saved } = previous ?? {}
  const sameServer = (previous?.server as ServerConfig | undefined)?.url === normalized.url
  writeAuth(id, { ...saved, ...(sameServer && gatewayKey ? { gatewayKey } : {}), loggedIn: true, user, server: normalized, tokens: sealTokens(tokens) })
  tokenRequests.delete(id)

  const f = accountsState()
  return statusOf(writeAccounts({ ...f, accounts: [account, ...f.accounts.filter((a) => a.id !== id)], currentId: id, lastServer: normalized }))
}

async function logout(): Promise<AuthStatus> {
  cancelAccountLogin()
  const current = currentAccount()
  if (current) {
    await beforeLogout().catch(() => {})
    const file = readAuth(current.id)
    const tokens = openTokens(file?.tokens)
    // 先把本地凭证删掉再去撤销，撤销失败也不能让用户留在登录态；dataKey 保留，数据还要能解
    writeAuth(current.id, { ...(file?.dataKey ? { dataKey: file.dataKey } : {}), loggedIn: false, user: current.user, server: current.server })
    if (tokens) {
      const endpoints = await discoverEndpoints(current.server.url)
      await Promise.all([revokeToken(endpoints, tokens.refreshToken), revokeToken(endpoints, tokens.accessToken)])
    }
  }
  // 等待期间可能已切到别的账号：只清掉仍指向本账号的当前项，不用旧快照覆盖中途的改动
  const latest = accountsState()
  if (!current || latest.currentId === current.id) writeAccounts({ ...latest, currentId: null })
  return statusOf(accountsState())
}

/** 本 profile 的数据密钥：没有就生成，safeStorage 加密后存在 auth.json；只在启动运行时时解开一次交给它 */
export function getDataKey(accountId: string): string {
  requireSecureStorage()
  const file = readAuth(accountId) ?? { loggedIn: false, user: null, server: null }
  const existing = openString(file.dataKey)
  if (existing) return existing
  if (file.dataKey) throw new Error(ErrorCode.credentialsLocked)
  const key = randomBytes(32).toString('base64')
  writeAuth(accountId, { ...file, dataKey: sealString(key) })
  return key
}

export function getGatewayKey(accountId: string): GatewayKey | null {
  const sealed = readAuth(accountId)?.gatewayKey
  if (!sealed) return null
  const raw = openString(sealed)
  if (raw === null) throw new Error(ErrorCode.credentialsLocked)
  return JSON.parse(raw) as GatewayKey
}

export function saveGatewayKey(accountId: string, key: GatewayKey | null): void {
  const file = readAuth(accountId)
  if (!file) throw new Error(ErrorCode.profileUnavailable)
  if (key && !file.loggedIn) throw new Error(ErrorCode.accountSignedOut)
  const { gatewayKey: _previous, ...rest } = file
  writeAuth(accountId, { ...rest, ...(key ? { gatewayKey: sealString(JSON.stringify(key)) } : {}) })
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
  const file = readAuth(accountId)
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
  const latest = readAuth(accountId)
  if (!latest?.loggedIn || latest.tokens?.data !== file.tokens?.data || (latest.server as ServerConfig).url !== server.url) return null
  writeAuth(accountId, { ...latest, tokens: sealTokens(fresh) })
  return fresh.accessToken
}

async function switchAccount(id: string): Promise<AuthStatus> {
  const f = accountsState()
  const account = f.accounts.find((a) => a.id === id)
  if (!account) throw new Error(ErrorCode.unknownAccount)
  // 退出过登录的账号没有 token，切回去要重新登录（登录的是谁就切到谁）
  if (!openTokens(readAuth(id)?.tokens)) return login(account.server)
  const lastUsedAt = new Date().toISOString()
  return statusOf(writeAccounts({ ...f, accounts: f.accounts.map((a) => (a.id === id ? { ...a, lastUsedAt } : a)), currentId: id, lastServer: account.server }))
}

/**
 * 移除账号：从索引摘掉、作废凭证。deleteData 为真时整个 profile 目录一起删；
 * 否则像退出登录那样只留数据密钥，会话等本机数据原地保留，同一用户重新登录会复用这个 profile（accountId 就是 user.id）。
 */
function removeAccount(id: string, deleteData: boolean): AccountList {
  const f = accountsState()
  const account = f.accounts.find(account => account.id === id)
  if (!account) throw new Error(ErrorCode.unknownAccount)
  const next = writeAccounts({ ...f, accounts: f.accounts.filter((a) => a.id !== id), currentId: f.currentId === id ? null : f.currentId })
  tokenRequests.delete(id)
  if (deleteData) rmSync(profileDir(id), { recursive: true, force: true })
  else {
    const file = readAuth(id)
    writeAuth(id, { ...(file?.dataKey ? { dataKey: file.dataKey } : {}), loggedIn: false, user: account.user, server: account.server })
  }
  authCache.delete(id)
  return accountList(next)
}

export function setupAccounts(): void {
  // 启动：读一次索引；当前账号的登录态顺带把旧格式凭据升级，升级失败不阻止启动
  reloadAccounts()
  const current = currentAccount()
  if (current) {
    try {
      readAuth(current.id, true)
    } catch (error) {
      console.warn('[auth] cannot read profile credentials:', (error as Error).message)
    }
  }
  handle('auth:status', none, () => statusOf(accountsState()))
  handle('auth:login', (args): [ServerConfig] => {
    if (!isValidServer(args[0])) throw new Error(ErrorCode.invalidServer)
    return [args[0]]
  }, async (_event, server) => {
    const r = await login(server).catch((error: unknown) => { throw loginFailure(error) })
    notifyAccountChanged()
    return r
  })
  handle('auth:cancelLogin', none, () => cancelAccountLogin())
  handle('auth:logout', none, async () => {
    const r = await logout()
    notifyAccountChanged()
    return r
  })
  app.on('before-quit', () => cancelAccountLogin())
  handle('accounts:list', none, () => accountList(accountsState()))
  const accountId = (args: unknown[]): [string] => {
    if (!isAccountId(args[0])) throw new Error(ErrorCode.invalidAccountId)
    return [args[0]]
  }
  handle('accounts:switch', accountId, async (_event, id) => {
    // 切回没有 token 的账号会重新走浏览器登录，失败形态与 auth:login 相同
    const r = await switchAccount(id).catch((error: unknown) => { throw loginFailure(error) })
    notifyAccountChanged()
    return r
  })
  // 第二个参数是“连本机数据一起删”，省略按保留
  const accountRemoval = (args: unknown[]): [string, boolean] => [...accountId(args), args[1] === undefined ? false : flag(args[1], ErrorCode.invalidRequest)]
  handle('accounts:remove', accountRemoval, async (_event, id, deleteData) => {
    if (!accountsState().accounts.some(account => account.id === id)) throw new Error(ErrorCode.unknownAccount)
    await beforeAccountUpdate(id)
    await beforeAccountRemoval(id, deleteData)
    const r = removeAccount(id, deleteData)
    notifyAccountChanged()
    return r
  })
  handle('shell:openExternal', (args): [string] => {
    const url = text(args[0], ErrorCode.invalidUrl, 8192)
    if (!/^https?:\/\//.test(url)) throw new Error(ErrorCode.invalidUrl)
    return [url]
  }, (_event, url) => shell.openExternal(url))
  handle('shell:revealInFolder', (args): [string] => {
    const target = text(args[0], ErrorCode.invalidPath, 8192)
    if (!isAbsolute(target)) throw new Error(ErrorCode.invalidPath)
    return [target]
  }, (_event, target) => {
    shell.showItemInFolder(target)
  })
}
