/**
 * [INPUT]: 依赖跨进程登录失败原因、账号索引、数据密钥封装、runtime-cli、系统默认协议应用与唤起接口、窗口显隐策略、公开品牌读取函数与内置 CA 验证。
 * [OUTPUT]: 提供账号状态、随账号目录保存的设备 ID、数据密钥与迁移清理检查、账号与品牌 IPC、校验绝对目录后用系统文件管理器打开、按请求及页面隔离的授权链接、浏览器查询、打开与取消、安全存储故障通知及登录失败原因。
 * [POS]: 串行协调宿主账号变更，记录向页面交付登录链接的耗时及系统唤起结果。已有密文但缺失密钥时拒绝初始化与迁移清理。通过回调通知 runtime，不反向导入运行时监督模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, shell, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { Account, AccountList, AuthStatus, AuthUser, LoginBrowser, ServerConfig } from '@monkeyai/host-bridge'
import { canOpenDocumentInDefaultApp, isAccountId, readServerBranding, resolveAccountId } from '@monkeyai/host-bridge'
import { CodedError, ErrorCode, errorCode, LOGIN_FAILURE_PREFIX } from '@monkeyai/protocol'
import { openString, profileMachineId, readAuthFile, requireSecureStorage, sealString, type AuthFile, dropLegacyCredentials as dropLegacyCredentialsFile, readLegacyCredentials, type LegacyCredentials } from './credentials'
import { captureMainFrame, flag, handle, mainFrameAlive, none, text, type MainFrameIdentity } from './ipc'
import { resolveLocale, type Locale } from './locale'
import { machineId, readPrefs } from './prefs'
import { listLoginBrowsers, LoginError, openLoginBrowser, runLogin, runLogout } from './runtime-cli'
import { desktopReturnURL } from './app-links'
import { showAppWindow } from './window-visibility.ts'
import { fetchWithServerCertificate } from './server-certificates'

// 仅用户发起的登录请求恢复指引；runtime 自动重连读取密钥时只返回错误。
let onLoginStorageUnavailable: () => void = () => {}
export function setLoginStorageUnavailableHandler(handler: () => void): void {
  onLoginStorageUnavailable = handler
}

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
// 更换地址或移除账号前停止它的运行时：它连着旧地址，凭据文件要换成新地址的
let beforeAccountUpdate: (accountId: string) => Promise<void> = async () => {}
let releaseAccountUpdate: (id: string) => void = () => {}
let updatingAccount: string | undefined
export function setBeforeAccountUpdate(fn: (accountId: string) => Promise<void>, release?: (id: string) => void): void {
  beforeAccountUpdate = fn
  releaseAccountUpdate = release ?? (() => {})
}
/** 退出登录前先让运行时撤销它保管的凭据；返回它是否确认做完 */
let beforeLogout: (id: string) => Promise<boolean> = async () => false
export function setLogoutHook(fn: typeof beforeLogout): void {
  beforeLogout = fn
}
/** 同一账号、同一地址重新登录后让正在运行的运行时重读凭据文件；没在跑或没就绪返回 false，它下次启动自己读 */
let reloadCredentials: (accountId: string, server: string) => Promise<boolean> = async () => false
export function setReloadCredentialsHook(fn: typeof reloadCredentials): void {
  reloadCredentials = fn
}

// 账号与 profile 隔离。
//
//   userData/
//     prefs.json              设备级界面偏好（不隔离）
//     accounts.json           账号索引：登录过的账号、当前账号、上次服务器
//     profiles/<accountId>/   每个稳定账号独立的本机数据：
//       auth.json               登录态、数据密钥和新目录的设备 ID（见 credentials.ts）
//       credentials.enc.json    runtime 保管的 token 与网关密钥，用数据密钥加密（docs/RUNTIME-ARCHITECTURE.md 第 7 节）
//       runtime.lock            runtime：同一 profile 只跑一个运行时的锁；credentials.lock 是改写凭据文件的短事务锁
//       runtime/                运行时数据：会话与事件日志（sessions/）、账号资源与引擎数据、本机 MCP 配置密文（ohmyagent/）
//       prefs.json              默认模型 ID、本机目录和规则
//       drafts.json             各输入框里没发出去的文字和附件
//       projects.json           本机项目；workspaces/ 是普通对话的工作区
//   Partitions/                Electron 内置浏览器分区，按稳定账号 ID 隔离
//
// 新账号 accountId = user.id；已有账号复用原 ID。服务器地址更新不改变 profile。
// 登录由运行时的 login 子命令完成（runtime-cli.ts）：main 开浏览器、在知道登录的是谁之后定下 profile 与数据密钥，
// token 直接进运行时的凭据文件，main 不经手。退出登录会撤销并删除 token，目录保留；切回一个已退出的账号会重新走一遍登录。
// 删除账号才删目录。
//
// 账号索引与各账号的登录态常驻内存：所有写入都经这里的函数并同步内存，只有启动和显式 reload 才读盘。
// 终端每个按键都要确认当前账号仍在登录态，不能每次都去读文件。

// 落盘的是 Account。AccountList 里的 loggedIn 是按内存登录态现算的视图字段，存下来会变陈旧。
interface AccountsFile {
  /** 仅保留目录名与用户 ID 不同的旧账号映射。 */
  retainedProfiles?: Record<string, string>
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
let legacyMachineId: string | undefined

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
  legacyMachineId = undefined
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
/** runtime 的凭据文件；退出登录、移除账号时 runtime 可能不在，main 兜底删掉 */
const runtimeCredentialsFile = (accountId: string) => join(profileDir(accountId), 'credentials.enc.json')

/** 登录态默认取内存；migrate 为 true 时重新读盘并升级旧格式，只在启动和登录时这么做 */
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

/** 托管 runtime 和桌面工作台共用当前账号的设备 ID。旧目录在升级后继续匹配原公钥和会话。 */
export function accountMachineId(accountId: string): string {
  return profileMachineId(readAuth(accountId)) ?? (legacyMachineId ??= machineId())
}

function writeLoginState(id: string, loggedIn: boolean, user: AuthUser, server: ServerConfig): void {
  const previous = readAuth(id)
  writeAuth(id, { loggedIn, user, server, dataKey: previous?.dataKey, machineId: previous?.machineId })
}

/** 旧版本 main 自己登录时存在 auth.json 里的 token 与网关密钥：升级后第一次拉起运行时时交接给它（runtime.ts） */
export function legacyCredentials(accountId: string): LegacyCredentials | null {
  return readLegacyCredentials(authFile(accountId))
}

/** 运行时接手了（就绪）：auth.json 里不再留旧凭据 */
export function dropLegacyCredentials(accountId: string): void {
  dropLegacyCredentialsFile(authFile(accountId))
  authCache.delete(accountId)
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

function locale(): Locale {
  return resolveLocale(readPrefs().locale, app.getLocale())
}

/** Electron 只可靠传递 message。保留运行时登录上下文，页面按当前语言解释原因。 */
function loginFailure(error: unknown): Error {
  const code = errorCode(error)
  if (code === ErrorCode.loginCancelled || code === ErrorCode.loginTimeout || code === ErrorCode.credentialsUnreadable) return new CodedError(code)
  // 按 name 而不是 instanceof 识别 LoginError：测试替身与不同模块实例产生的错误也要能认出
  if (error instanceof Error && error.name === 'LoginError') {
    const reason = (error as LoginError).reason
    return reason === ErrorCode.certificateUntrusted ? new CodedError(ErrorCode.certificateUntrusted) : new Error(LOGIN_FAILURE_PREFIX + reason)
  }
  return error instanceof Error ? error : new Error(String(error))
}

/** 系统唤起协议不可用时，登录完成后直接恢复应用窗口。 */
function bringAppToFront(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isMinimized()) win.restore()
    showAppWindow(win)
    win.focus()
  }
  app.focus({ steal: true })
}

// ---- 系统浏览器登录 ----
let browserOpenAttempt = 0

function browserOpenFailure(error: unknown, url: string): string {
  const native = error as NodeJS.ErrnoException | null
  const code = native?.code ?? native?.errno
  let reason = String(native?.message || error || 'unknown')
    .replaceAll(url, '[URL]')
    .replace(/\bhttps?(?::\/\/|%3a%2f%2f)[^\s"'<>]+/gi, '[URL]')
  // 系统错误可能单独回显授权参数。按本次请求值脱敏，保留原生错误码和引号。
  const query = new URLSearchParams(url.split('?', 2)[1])
  for (const key of ['state', 'code_challenge', 'code', 'code_verifier', 'access_token', 'refresh_token']) {
    const value = query.get(key)
    if (value) reason = reason.replaceAll(value, '[redacted]')
  }
  const safeCode = /^[\w-]{1,64}$/.test(String(code ?? '')) ? ` code=${code}` : ''
  return `${safeCode} reason=${JSON.stringify(reason.slice(0, 512))}`
}

async function openAuthorizeUrl(url: string): Promise<void> {
  const attempt = ++browserOpenAttempt
  if (process.env.MONKEYAI_OAUTH_NO_BROWSER) {
    console.info(`[auth] browser open skipped attempt=${attempt} reason=MONKEYAI_OAUTH_NO_BROWSER`)
    console.log(`[auth] authorize url: ${url}`)
    return
  }
  // runtime-cli 只交付 HTTP(S) 地址。查询默认应用时只传源，不传本次授权参数。
  const protocol = url.startsWith('https:') ? 'https:' : 'http:'
  let handler = 'unknown'
  try {
    handler = app.getApplicationNameForProtocol(new URL(url).origin) || 'none'
  } catch { /* 查询失败仍将链接交给系统。 */ }
  console.info(`[auth] browser open requested attempt=${attempt} protocol=${protocol} handler=${JSON.stringify(handler.slice(0, 128))}`)
  try {
    await shell.openExternal(url)
    console.info(`[auth] browser open accepted attempt=${attempt}`)
  } catch (error) {
    console.warn(`[auth] cannot open the browser: attempt=${attempt}${browserOpenFailure(error, url)}`)
  }
}

let pendingLogin: AbortController | null = null
/** 中止已经开始、正在等浏览器的登录 */
function cancelAccountLogin(): void {
  pendingLogin?.abort(new CodedError(ErrorCode.loginCancelled))
}

/** 用户点了取消：正在等浏览器的登录中止，还排在队里没开始的登录也作废（它开始时会发现自己被取代） */
function cancelLogin(): void {
  accountTickets++
  cancelAccountLogin()
}

/**
 * 会写或删运行时凭据文件的账号操作排成一队：登录（包括切到要重新登录的账号）、退出、移除账号。
 * 退出还在撤销时开始的一次登录要等退出做完，不然退出最后兜底删凭据文件会把新登录刚写的删掉、把当前账号清空，
 * 而 auth.json 记着已登录。切到已登录的账号只改索引，不排队，退出等运行时撤销时也能马上切过去。
 * 新来的操作先取消还在等浏览器的登录，免得排在一次可能要等好几分钟的授权后面。
 */
let accountQueue: Promise<unknown> = Promise.resolve()
let accountTickets = 0
/** run 拿到的 superseded() 为真表示排队期间又来了新操作：还没开始的登录就此作废（新操作原本就会取消它） */
function accountOperation<T>(run: (superseded: () => boolean) => Promise<T>): Promise<T> {
  cancelAccountLogin()
  const ticket = ++accountTickets
  const next = accountQueue.catch(() => {}).then(async () => {
    try { return await run(() => accountTickets !== ticket) }
    finally {
      if (updatingAccount !== undefined) releaseAccountUpdate(updatingAccount)
      updatingAccount = undefined
    }
  })
  accountQueue = next.catch(() => {})
  return next
}

async function login(server: ServerConfig, superseded: () => boolean = () => false, onAuthorize?: (url: string) => void): Promise<AuthStatus> {
  cancelAccountLogin()
  if (superseded()) throw new CodedError(ErrorCode.loginCancelled)
  try {
    requireSecureStorage()
  } catch (error) {
    onLoginStorageUnavailable()
    throw error
  }
  const attempt = new AbortController()
  pendingLogin = attempt
  try {
    return await completeLogin(server, attempt.signal, onAuthorize)
  } finally {
    attempt.abort() // 登录结束时一并收起仍在等待选择的浏览器窗口。
    if (pendingLogin === attempt) pendingLogin = null
  }
}

/** 账号从列表移除后，保留数据的旧目录仍可按原用户找回。 */
function loginProfileId(state: AccountsFile, userId: string): string {
  const id = resolveAccountId(state.accounts, userId, state.currentId)
  if (!state.retainedProfiles || state.accounts.some(account => account.id === id)) return id
  const profiles = state.retainedProfiles
  const target = Object.hasOwn(profiles, userId) ? profiles[userId] : id
  if (!isAccountId(target) || state.accounts.some(account => account.id === target) ||
      Object.entries(profiles).some(([owner, path]) => path === target && owner !== userId)) {
    throw new CodedError(ErrorCode.accountIdConflict)
  }
  return target
}

async function completeLogin(server: ServerConfig, signal: AbortSignal, onAuthorize?: (url: string) => void): Promise<AuthStatus> {
  const normalized: ServerConfig = { kind: server.kind, url: server.url.replace(/\/+$/, '') }
  const chosen: { id?: string } = {}
  const desktopReturn = desktopReturnURL()
  const user: AuthUser = await runLogin({
    server: normalized.url,
    lang: locale(),
    desktopReturn,
    signal,
    authorize: url => {
      if (signal.aborted) return
      onAuthorize?.(url)
      void openAuthorizeUrl(url)
    },
    // 登录的是谁定了：新账号的 profile 按用户 ID 建，已有账号复用原 ID；换了地址就先停掉它的运行时（它连着旧地址）。
    // 同一地址重新登录（token 过期是最常见的情况）不停：凭据文件写好后让它重读，正在跑的任务不受影响
    async target(signedIn) {
      const before = accountsState()
      const id = loginProfileId(before, signedIn.id)
      chosen.id = id
      const existing = before.accounts.find(account => account.id === id)
      // 取消和 user 事件可能同时到：已经取消的登录不能再去停正在跑的运行时
      signal.throwIfAborted()
      if (existing && existing.server.url !== normalized.url) {
        updatingAccount = id
        await beforeAccountUpdate(id)
        if (signal.aborted) notifyAccountChanged()
      }
      signal.throwIfAborted()
      // 登录时重新读盘并迁移旧格式；dataKey 保护已有本机数据，没有就生成
      readAuth(id, true)
      const dataKey = getDataKey(id)
      for (const sub of ['runtime', 'packages']) mkdirSync(join(profileDir(id), sub), { recursive: true })
      return { profileDir: profileDir(id), dataKey }
    },
  })
  if (chosen.id === undefined) throw new LoginError('invalid_user')
  const id = chosen.id
  const account: Account = { id, server: normalized, user, lastUsedAt: new Date().toISOString() }
  writeLoginState(id, true, user, normalized)
  if (!desktopReturn) bringAppToFront()
  const f = accountsState()
  const status = statusOf(writeAccounts({ ...f, accounts: [account, ...f.accounts.filter((a) => a.id !== id)], currentId: id, lastServer: normalized }))
  // 这个账号的运行时正连着同一地址：凭据文件已经是新的，叫它重读；换了地址的由账号变化通知重启
  await reloadCredentials(id, normalized.url)
  return status
}

async function logout(): Promise<AuthStatus> {
  cancelAccountLogin()
  const current = currentAccount()
  if (current) {
    updatingAccount = current.id
    const confirmed = await beforeLogout(current.id).catch(() => false)
    // 先把本地登录态改掉再去撤销，撤销失败也不能让用户留在登录态；dataKey 保留，数据还要能解
    writeLoginState(current.id, false, current.user, current.server)
    // 运行时没能自己撤销（没起来、崩溃退避中、超时）：用数据密钥让 logout 子命令替它撤销
    if (!confirmed) await revokeRuntimeCredentials(current.id, current.server.url)
    rmSync(runtimeCredentialsFile(current.id), { force: true })
  }
  // 等待期间可能已切到别的账号：只清掉仍指向本账号的当前项，不用旧快照覆盖中途的改动
  const latest = accountsState()
  if (!current || latest.currentId === current.id) writeAccounts({ ...latest, currentId: null })
  return statusOf(accountsState())
}

/** 撤销 runtime 保管在 credentials.enc.json 里的凭据（网关密钥、两个 token）并删掉文件；解不开钥匙串就只能删文件 */
async function revokeRuntimeCredentials(accountId: string, server: string): Promise<void> {
  const dataKey = openString(readAuth(accountId)?.dataKey)
  if (!dataKey) {
    console.warn('[main] cannot open the data key; deleting the runtime credentials without revoking them')
    return
  }
  await runLogout(profileDir(accountId), dataKey, server)
}

/** 当前与历史版本使用 profile 数据密钥加密的文件；普通会话与偏好不阻止首次初始化。 */
const encryptedProfileFiles = [
  'credentials.enc.json',
  'device.enc.json',
  'mcp.enc.json',
  'gateway.enc.json',
  join('runtime', 'ohmyagent', 'connectors', 'user', 'local.enc.json'),
]

function hasEncryptedProfileData(accountId: string): boolean {
  const root = profileDir(accountId)
  for (const relative of encryptedProfileFiles) {
    try {
      // 空文件或悬空链接也可能是损坏的旧数据，不能按新账号初始化。
      lstatSync(join(root, relative))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CodedError(ErrorCode.credentialsUnreadable, error)
    }
  }
  return false
}

/** 复用 profile 数据密钥；仅在没有密钥且没有旧密文时生成，safeStorage 封装后存入 auth.json。 */
export function getDataKey(accountId: string): string {
  requireSecureStorage()
  const file = readAuth(accountId)
  profileMachineId(file)
  const existing = openString(file?.dataKey)
  if (existing) return existing
  if (file?.dataKey) throw new Error(ErrorCode.credentialsLocked)
  if (hasEncryptedProfileData(accountId)) throw new CodedError(ErrorCode.credentialsUnreadable)
  // 登录先初始化空目录，再创建业务子目录。留有旧记录的目录继续使用安装级 ID。
  const root = profileDir(accountId)
  mkdirSync(root, { recursive: true })
  const profile: AuthFile = file ?? { loggedIn: false, user: null, server: null }
  // 首次写入在 rename 前中断时可能只留下临时文件，重试仍属于全新目录。
  if (!file && readdirSync(root).every(name => /^auth\.json\.\d+\.tmp$/.test(name))) {
    profile.machineId = randomUUID()
  }
  const key = randomBytes(32).toString('base64')
  writeAuth(accountId, { ...profile, dataKey: sealString(key) })
  return key
}

/**
 * 迁移数据位置后、删除旧数据前的确认：每个 profile 的数据密钥都还能解开，说明安全存储的密钥
 * （Windows 上在 Local State 里）跟着到了新位置。移除账号时保留的 profile 不在索引里，但重新登录要复用它的密钥，
 * 所以按目录逐个查。auth.json 损坏、读取失败或缺失密钥但留有密文时，保留旧位置的数据。
 * 没有密钥且没有密文的 profile 无需确认；密钥解封失败或为空时返回 false，与 getDataKey 一致。
 */
export function dataKeysReadable(): boolean {
  let ids: string[]
  try {
    ids = readdirSync(profilesRoot(), { withFileTypes: true }).filter((entry) => entry.isDirectory() && isAccountId(entry.name)).map((entry) => entry.name)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  return ids.every((id) => {
    try {
      const file = readAuthFile(authFile(id), false)
      profileMachineId(file)
      return file?.dataKey ? Boolean(openString(file.dataKey)) : !hasEncryptedProfileData(id)
    } catch {
      return false
    }
  })
}

async function switchAccount(id: string, superseded: () => boolean = () => false, onAuthorize?: (url: string) => void): Promise<AuthStatus> {
  const f = accountsState()
  const account = f.accounts.find((a) => a.id === id)
  if (!account) throw new Error(ErrorCode.unknownAccount)
  // 退出过登录的账号切回去要重新登录（登录的是谁就切到谁）
  if (!isLoggedIn(id)) return login(account.server, superseded, onAuthorize)
  const lastUsedAt = new Date().toISOString()
  return statusOf(writeAccounts({ ...f, accounts: f.accounts.map((a) => (a.id === id ? { ...a, lastUsedAt } : a)), currentId: id, lastServer: account.server }))
}

/**
 * 移除账号：从索引摘掉、作废凭证。deleteData 为真时整个 profile 目录一起删；
 * 保留目录时标记为未登录，设备身份、数据密钥和会话随目录保留。
 */
async function removeAccount(id: string, deleteData: boolean): Promise<AccountList> {
  const f = accountsState()
  const account = f.accounts.find(account => account.id === id)
  if (!account) throw new Error(ErrorCode.unknownAccount)
  // 删除失败或进程中断时保留账号入口，停止当前账号的自动启动，让用户能重试删除。
  if (f.currentId === id) writeAccounts({ ...f, currentId: null })
  // 它的 runtime 已经停了（beforeAccountUpdate）：runtime 保管的凭据由这里撤销，不能随目录一起无声消失
  try {
    await revokeRuntimeCredentials(id, account.server.url)
    if (deleteData) rmSync(profileDir(id), { recursive: true, force: true })
    else {
      writeLoginState(id, false, account.user, account.server)
      rmSync(runtimeCredentialsFile(id), { force: true })
    }
  } finally {
    authCache.delete(id)
  }
  const latest = accountsState()
  const retained = { ...latest.retainedProfiles, [account.user.id]: id }
  if (deleteData || id === account.user.id) delete retained[account.user.id]
  return accountList(writeAccounts({
    ...latest,
    accounts: latest.accounts.filter(a => a.id !== id),
    retainedProfiles: Object.keys(retained).length ? retained : undefined,
  }))
}

interface LoginRequestOwner {
  requestId: string | undefined
  sender: WebContents
  frame: MainFrameIdentity | undefined
  authorization?: {
    url: string
    listing?: Promise<LoginBrowser[]>
    opening?: Promise<void>
  }
}

let pendingLoginRequest: LoginRequestOwner | null = null

function activeBrowserRequest(event: IpcMainInvokeEvent, url: string) {
  const owner = pendingLoginRequest
  const authorization = owner?.authorization
  const signal = pendingLogin?.signal
  if (!authorization || authorization.url !== url || !signal || signal.aborted || owner.sender !== event.sender || !mainFrameAlive(owner.sender, owner.frame)) {
    throw new Error(ErrorCode.invalidRequest)
  }
  return { authorization, signal }
}

/** 排队前登记请求归属；链接回传与显式取消共用同一请求及主 frame 身份。 */
async function runAccountLogin(event: IpcMainInvokeEvent, requestId: string | undefined, run: (superseded: () => boolean, onAuthorize?: (url: string) => void) => Promise<AuthStatus>): Promise<AuthStatus> {
  const startedAt = performance.now()
  const owner: LoginRequestOwner = { requestId, sender: event.sender, frame: requestId ? captureMainFrame(event.sender) : undefined }
  pendingLoginRequest = owner
  const onAuthorize = requestId ? (url: string) => {
    if (pendingLoginRequest !== owner || !mainFrameAlive(owner.sender, owner.frame)) return
    if (owner.authorization?.url !== url) owner.authorization = { url }
    owner.sender.send('auth:authorize', { requestId, url })
    console.info(`[auth] authorize delivered elapsed_ms=${Math.round(performance.now() - startedAt)}`)
  } : undefined
  try {
    return await accountOperation(superseded => run(superseded, onAuthorize))
  } finally {
    if (pendingLoginRequest === owner) pendingLoginRequest = null
  }
}

export function setupAccounts(): void {
  // 启动：读一次索引；当前账号的登录态顺带把旧格式升级，升级失败不阻止启动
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
  const serverConfig = (args: unknown[]): [ServerConfig] => {
    if (!isValidServer(args[0])) throw new Error(ErrorCode.invalidServer)
    return [args[0]]
  }
  handle('auth:branding', serverConfig, (_event, server) => readServerBranding(server.url, (input, init) => fetchWithServerCertificate(input, init, server.url)))
  const requestId = (args: unknown[]): string | undefined => args[1] === undefined ? undefined : text(args[1], ErrorCode.invalidRequest, 64)
  handle('auth:login', (args): [ServerConfig, string | undefined] => [serverConfig(args)[0], requestId(args)], async (event, server, id) => {
    const r = await runAccountLogin(event, id, (superseded, onAuthorize) => login(server, superseded, onAuthorize)).catch((error: unknown) => { throw loginFailure(error) })
    notifyAccountChanged()
    return r
  })
  const loginUrl = (value: unknown) => text(value, ErrorCode.invalidRequest, 64 * 1024)
  handle('auth:listLoginBrowsers', (args): [string] => [loginUrl(args[0])], async (event, url) => {
    const { authorization, signal } = activeBrowserRequest(event, url)
    authorization.listing ??= listLoginBrowsers(url, signal).finally(() => { authorization.listing = undefined })
    const browsers = await authorization.listing
    if (activeBrowserRequest(event, url).authorization !== authorization) throw new Error(ErrorCode.invalidRequest)
    return browsers
  })
  handle('auth:chooseLoginBrowser', (args): [string, string | undefined] =>
    [loginUrl(args[0]), args[1] === undefined ? undefined : text(args[1], ErrorCode.invalidRequest, 4096)], async (event, url, browserId) => {
    const { authorization, signal } = activeBrowserRequest(event, url)
    authorization.opening ??= openLoginBrowser(url, signal, browserId).finally(() => { authorization.opening = undefined })
    await authorization.opening
  })
  handle('auth:cancelLogin', (args): [string | undefined] => [args[0] === undefined ? undefined : text(args[0], ErrorCode.invalidRequest, 64)], (event, id) => {
    if (id !== undefined && (!pendingLoginRequest || pendingLoginRequest.requestId !== id || pendingLoginRequest.sender !== event.sender || !mainFrameAlive(event.sender, pendingLoginRequest.frame))) return
    cancelLogin()
  })
  handle('auth:logout', none, async () => {
    const r = await accountOperation(logout)
    notifyAccountChanged()
    return r
  })
  app.on('before-quit', () => cancelLogin())
  handle('accounts:list', none, () => accountList(accountsState()))
  const accountId = (args: unknown[]): [string] => {
    if (!isAccountId(args[0])) throw new Error(ErrorCode.invalidAccountId)
    return [args[0]]
  }
  handle('accounts:switch', (args): [string, string | undefined] => [accountId(args)[0], requestId(args)], async (event, id, request) => {
    // 切回没有 token 的账号会重新走浏览器登录，失败形态与 auth:login 相同
    const r = await (isLoggedIn(id) ? switchAccount(id) : runAccountLogin(event, request, (superseded, onAuthorize) => switchAccount(id, superseded, onAuthorize))).catch((error: unknown) => { throw loginFailure(error) })
    notifyAccountChanged()
    return r
  })
  // 第二个参数是“连本机数据一起删”，省略按保留
  const accountRemoval = (args: unknown[]): [string, boolean] => [...accountId(args), args[1] === undefined ? false : flag(args[1], ErrorCode.invalidRequest)]
  handle('accounts:remove', accountRemoval, async (_event, id, deleteData) => {
    const r = await accountOperation(async () => {
      if (!accountsState().accounts.some(account => account.id === id)) throw new Error(ErrorCode.unknownAccount)
      updatingAccount = id
      await beforeAccountUpdate(id)
      await beforeAccountRemoval(id, deleteData)
      return removeAccount(id, deleteData)
    })
    notifyAccountChanged()
    return r
  })
  handle('shell:openExternal', (args): [string] => {
    const url = text(args[0], ErrorCode.invalidUrl, 8192)
    if (!/^https?:\/\//.test(url)) throw new Error(ErrorCode.invalidUrl)
    return [url]
  }, (_event, url) => shell.openExternal(url))
  handle('shell:openDirectory', (args): [string] => {
    const target = text(args[0], ErrorCode.invalidPath, 8192)
    if (!isAbsolute(target)) throw new Error(ErrorCode.invalidPath)
    return [target]
  }, async (_event, target) => {
    if (!(await stat(target)).isDirectory()) throw new Error(ErrorCode.invalidPath)
    const failure = await shell.openPath(target)
    if (failure) throw new Error(failure)
  })
  handle('shell:revealInFolder', (args): [string] => {
    const target = text(args[0], ErrorCode.invalidPath, 8192)
    if (!isAbsolute(target)) throw new Error(ErrorCode.invalidPath)
    return [target]
  }, (_event, target) => {
    shell.showItemInFolder(target)
  })
  handle('shell:openFileInDefaultApp', (args): [string] => {
    const target = text(args[0], ErrorCode.invalidPath, 8192)
    if (!isAbsolute(target) || !canOpenDocumentInDefaultApp(target)) throw new Error(ErrorCode.invalidPath)
    return [target]
  }, async (_event, target) => {
    const file = await realpath(target)
    if (!canOpenDocumentInDefaultApp(file)) throw new Error(ErrorCode.invalidPath)
    const info = await stat(file)
    if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o111) !== 0)) throw new Error(ErrorCode.invalidPath)
    const failure = await shell.openPath(file)
    if (failure) throw new Error(failure)
  })
}
