import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain, shell } from 'electron'
import type { Account, AccountList, AuthStatus, AuthUser, ServerConfig } from '@monkeyai/host-bridge'

// 账号与 profile 隔离。
//
//   userData/
//     prefs.json              设备级界面偏好（不隔离）
//     accounts.json           账号索引：登录过的账号、当前账号、上次服务器
//     profiles/<accountId>/   按"服务器 + 用户"隔离的一切：
//       auth.json               登录态（真实实现：refresh token 的密文引用）
//       runtime/                运行时数据：会话、事件日志、产物索引
//       config/                 团队配置缓存与 ETag
//       skills/                 技能包缓存
//       browser/                内嵌浏览器的 session partition 数据（Electron 由 partition 名决定）
//
// accountId = sha256(server.url + "\n" + user.id) 的前 16 位。
// 退出登录只清当前指针，目录保留，下次切回来不用重新登录（真实实现里取决于 refresh token 是否还有效）；
// 删除账号才删目录。骨架阶段 login 是模拟登录。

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

function login(server: ServerConfig): AuthStatus {
  // 骨架阶段的模拟登录。真实实现：系统浏览器 OAuth → 换 token → 从 /me 取用户 → refresh token 入密钥库。
  const user: AuthUser = { id: 'demo', name: '演示用户' }
  const normalized: ServerConfig = { kind: server.kind, url: server.url.replace(/\/+$/, '') }
  const id = accountIdFor(normalized, user.id)
  const account: Account = { id, server: normalized, user, lastUsedAt: new Date().toISOString() }

  for (const sub of ['runtime', 'config', 'skills']) mkdirSync(join(profileDir(id), sub), { recursive: true })
  writeJsonAtomic(join(profileDir(id), 'auth.json'), { loggedIn: true, user, server: normalized })

  const f = readAccounts()
  f.accounts = [account, ...f.accounts.filter((a) => a.id !== id)]
  f.currentId = id
  f.lastServer = normalized
  return statusOf(writeAccounts(f))
}

function logout(): AuthStatus {
  const f = readAccounts()
  const current = f.accounts.find((a) => a.id === f.currentId)
  if (current) writeJsonAtomic(join(profileDir(current.id), 'auth.json'), { loggedIn: false, user: current.user, server: current.server })
  f.currentId = null
  return statusOf(writeAccounts(f))
}

function switchAccount(id: string): AuthStatus {
  const f = readAccounts()
  const account = f.accounts.find((a) => a.id === id)
  if (!account) throw new Error('unknown account')
  account.lastUsedAt = new Date().toISOString()
  writeJsonAtomic(join(profileDir(id), 'auth.json'), { loggedIn: true, user: account.user, server: account.server })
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
  ipcMain.handle('auth:login', (_event, server: unknown) => {
    if (!isValidServer(server)) throw new Error('invalid server config')
    return login(server)
  })
  ipcMain.handle('auth:logout', () => logout())
  ipcMain.handle('accounts:list', () => {
    const f = readAccounts()
    return { accounts: f.accounts, currentId: f.currentId } satisfies AccountList
  })
  ipcMain.handle('accounts:switch', (_event, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) throw new Error('invalid account id')
    return switchAccount(id)
  })
  ipcMain.handle('accounts:remove', (_event, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) throw new Error('invalid account id')
    return removeAccount(id)
  })
  ipcMain.handle('shell:openExternal', (_event, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('invalid url')
    return shell.openExternal(url)
  })
}
