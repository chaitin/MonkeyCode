/**
 * [INPUT]: 依赖账号索引、目标绑定、跨版本 frame 检查、平台环境与系统信息、宿主解析出的服务端地址、注入的 WebSocket。
 * [OUTPUT]: 提供运行时生命周期、固定页面端点、按规范 UUID 识别的本机目录行、账号业务代理与含服务器地址的本机/远程原生传输作用域；握手失败重验票据，账号变化清空凭据；本机远程状态按账号和进程隔离，停止时作废。记录启动 PID 和等待 ready 期间的 stderr 静默时长。
 * [POS]: Electron 到 Go runtime 的宿主生命周期；远程票据失败时向页面保留原因码；启动超期按账号恢复，窗口交接以撤权回执或真实退出为准。停止请求共用收尾，退出期间禁止重新启动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { machineId, readPrefs } from './prefs'
import { DeviceWindows, type DeviceAccountContext } from './device-windows'
import { DeviceConnections } from './device-connections'
import { app, type WebContents } from 'electron'
import { currentAccount, loggedInAccounts, dropLegacyCredentials, getDataKey, legacyCredentials, profileDir, setAccountChangeListener, setBeforeAccountUpdate, setLogoutHook, setReloadCredentialsHook } from './accounts'
import { captureMainFrame, handle, mainFrameAlive, text } from './ipc'
import { runtimeOutputLogger, writeLog } from './logging'
import { deviceName, osName as deviceOsName, osVersion } from './os-info'
import { engineBin, runtimeBin } from './runtime-bin'
import { runtimeSpawnEnv } from './runtime-env'
import { resolutionEnv } from './server-addresses'
import { initialRestartState, isCircuitOpen, recordUnexpectedExit, restartDelayMs, RESTART_COOLDOWN_MS, type RestartState } from './restart-policy'
import type { Account } from '@monkeyai/host-bridge'
import type { RuntimeEndpoint, DeviceTarget, DeviceDirectory, DeviceTicket, RemoteServiceStatus } from '@monkeyai/protocol'
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { activateBrowserRuntime, browserService, closeBrowserRuntime, setBrowserCapabilityListener } from './browser/setup'
import { browserCapability } from './browser/capability'
import { CapabilityHost, type CapabilityProvider } from '@monkeyai/capability-kit'

let onSessionDeleted: (accountId: string, sessionId: string) => void = () => {}
export function setSessionDeletedListener(listener: typeof onSessionDeleted): void { onSessionDeleted = listener }
/** runtime 的本机 HTTP 面变了（就绪给地址、退出或停止给 null）：设计能力进程据此重连 */
let onEndpoint: (endpoint: RuntimeEndpoint | null) => void = () => {}
export function setRuntimeEndpointListener(listener: typeof onEndpoint): void { onEndpoint = listener }
/** null 表示宿主状态已作废，仅清理本机资源，不触发页面查询。 */
let onDeviceRemoteChanged: (status: RemoteServiceStatus | null) => void = () => {}
let remoteStatusSequence = 0
export function setDeviceRemoteChangedListener(listener: typeof onDeviceRemoteChanged): void {
  onDeviceRemoteChanged = listener
  void refreshDeviceRemoteStatus()
}
let onDeviceScopeChanged: () => void = () => {}
export function setDeviceScopeChangedListener(listener: () => void): void { onDeviceScopeChanged = listener }

// 每个有定时工作的账号保留自己的运行时；私有管道切换窗口权限，不重启正在执行的任务。
// init 行（参数、数据密钥、本机连接 token）经 stdin 交过去，它起好本机 HTTP 面后在 stdout 报
// {"event":"ready","port"}。之后页面与 main 都经它的本机 HTTP 面用 WebSocket 连 /acp，地址与 token 由 runtime:endpoint 交给页面，
// main 以能力进程身份连上去（@monkeyai/capability-kit 的 CapabilityHost）。
// 意外退出后按指数退避重新拉起，连续失败进入熔断；停止时关 stdin（运行时视同宿主离开）并优雅等待，过期强杀，保证同一 profile 只有一个运行时。
// 二进制的位置见 runtime-bin.ts。

/** 上报给服务端的 device 字段；取值规则见 os-info.ts */
function deviceIdentity(): { platform: string; os_version: string } {
  return { platform: deviceOsName(), os_version: osVersion() }
}

export type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'exited'

/** 优雅退出预算；运行时自身的 shutdown 上限必须严格小于它 */
const STOP_GRACE_MS = 10_000
/** 强杀后等待 exit 事件的上限 */
const STOP_KILL_MS = 3_000
const READY_TIMEOUT_MS = 20_000
const STARTUP_DEADLINE_MS = 90_000
const REVOKE_TIMEOUT_MS = 2_000
const UNRESPONSIVE_GRACE_MS = 1_000
const LOGOUT_TIMEOUT_MS = 10_000
/** 重新登录后等待运行时确认凭据交接的上限 */
const RELOAD_TIMEOUT_MS = 15_000

let child: ChildProcess | null = null
/** 每个账号独占一个进程和一条宿主管道；窗口权限不随进程的存活而保留。 */
interface AccountProcess {
  account: Account
  proc: ChildProcess
  token: string
  port: number
  scopes: boolean
  background: boolean
  handoff: boolean
  seq: number
  pending?: (work?: boolean) => void
  reload?: boolean
  clearStartup?: () => void
  retryOnExit?: boolean
  resumeOnExit?: boolean
}
const processes = new Map<string, AccountProcess>()
// 终止等待可以超时；账号目录和已公布的窗口凭据不能因此被视为已释放。
const retiring = new Map<string, AccountProcess>()
let windowOwner: AccountProcess | null = null
const suspendedAccounts = new Set<string>()
const checkedBackground = new Set<string>()
// 退避跟随账号，不跟随窗口；前后台共用同一次失败的重试期限。
const failures = new Map<string, RestartState>()
let restoreTimer: ReturnType<typeof setTimeout> | undefined
let status: RuntimeStatus = 'stopped'
let activeProfile: string | null = null
let activeServerUrl: string | null = null
let transition: Promise<void> = Promise.resolve()
let stopping: Promise<void> | null = null
let draining: Promise<void> | null = null
let quitting = false
let backoff: { id: string; waited: Promise<boolean>; cancel: () => void } | null = null
/** 就绪的运行时报来的本机 HTTP 面 */
let endpoint: RuntimeEndpoint | null = null
/** 当前运行时所属的账号；会话删除通知按它找到要收尾的终端与预览 */
let activeAccountId: string | null = null
/** 页面来源，运行时的 HTTP 面只放行它 */
let webOrigin = ''
/** main 作为能力进程连 runtime：注册浏览器能力，应答会话生命周期 */
let capabilities: CapabilityHost | null = null
const readyWaiters: { resolve: () => void; reject: (error: Error) => void }[] = []
/** 运行时还在启动时来的重读凭据请求：它启动时读的可能是旧文件，就绪后补一次 */
let reloadWhenReady: { accountId: string; server: string } | null = null

export function runtimeStatus(): RuntimeStatus {
  return status
}

// ---- 本机远程状态 ----
// 无窗口时也读取保存的开关；账号、进程或新通知变化后丢弃旧响应。
function clearDeviceRemoteStatus(): void {
  remoteStatusSequence++
  onDeviceRemoteChanged(null)
}

async function refreshDeviceRemoteStatus(): Promise<void> {
  const request = ++remoteStatusSequence
  const proc = child, selected = endpoint, account = currentAccount()
  if (quitting || !proc || !selected || status !== 'ready' || !account || activeAccountId !== account.id || activeServerUrl !== account.server.url) {
    onDeviceRemoteChanged(null)
    return
  }
  const current = () => !quitting && request === remoteStatusSequence && child === proc && endpoint === selected && currentAccount() === account
  try {
    const value = await runtimeRequest<RemoteServiceStatus>(M.deviceRemoteStatus.name, {})
    if (current()) onDeviceRemoteChanged(value)
  } catch {
    // 暂时读不到状态不改变同一进程已确认的开关；能力连接恢复后会再次读取。
    if (current()) writeLog('warn', 'main', 'remote access state refresh failed')
  }
}

/** 连续启动失败后的熔断：期间不再拉起运行时，连接请求直接失败 */
export function runtimeFailed(): boolean {
  const account = currentAccount(), state = account && failures.get(account.id)
  return !!state && isCircuitOpen(state, Date.now())
}

function settleReadyWaiters(error?: Error): void {
  for (const waiter of readyWaiters.splice(0)) error ? waiter.reject(error) : waiter.resolve()
}

/** ready 状态行里的端口；格式不对按没有处理 */
function runtimeEndpoint(port: unknown, token: string): RuntimeEndpoint | null {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
  return { httpBase: `http://127.0.0.1:${port}`, token }
}

type Logger = ReturnType<typeof runtimeOutputLogger>

/** stdout 的一行：JSON 状态行按事件处理，别的照常进日志 */
function onStdoutLine(record: AccountProcess, raw: string, logger: Logger): void {
  const {proc,account} = record
  const line = raw.trim()
  if (!line) return
  let event: { event?: unknown; port?: unknown; version?: unknown; reason?: unknown; credentials?: unknown; desktopScopes?: boolean; seq?: number; work?: boolean } | null = null
  if (line.startsWith('{')) {
    try { event = JSON.parse(line) } catch { event = null }
  }
  if (event?.event === 'desktopScope') {
    if (event.seq === record.seq && typeof event.work === 'boolean') record.pending?.(event.work)
    return
  }
  if (event?.event === 'scheduleIdle') {
    const seq = event.seq ?? 0
    if (record.background && seq === record.seq && processes.get(account.id) === record) {
      checkedBackground.add(account.id)
      transition = transition.catch(() => {}).then(async () => {
        if (seq === record.seq && record.background && processes.get(account.id) === record && currentAccount()?.id !== account.id) await terminateRecord(record)
      })
    }
    return
  }
  if (!event || event.event !== 'ready') {
    // 起不来的原因（例如 profile 被还没退干净的旧运行时占着：profile_locked）进控制台；进程退出后按退避重试
    if (event?.event === 'error' && child === proc) console.error(`[main] runtime refused to start: ${typeof event.reason === 'string' ? event.reason : 'unknown'}`)
    logger.write(line + '\n')
    return
  }
  // 同一账号改地址时旧进程可能仍在退出，它的状态行不再算数
  if (processes.get(account.id) !== record) return
  const ready = runtimeEndpoint(event.port, record.token)
  if (!ready) {
    // 页面和 main 只经本机 HTTP 面连运行时：报不出端口就当它没起来，按崩溃处理
    console.error('[main] runtime reported ready without a usable port; restarting it')
    forceKill(proc)
    return
  }
  record.port = event.port as number
  failures.delete(account.id)
  record.scopes = event.desktopScopes === true
  // 旧凭据只有运行时确认写进了自己的凭据文件（ready 里 credentials 为 saved）才从 auth.json 去掉；
  // 没写进去（磁盘满、权限不对）时它只在内存里，删掉旧副本就丢了唯一能持久恢复登录的那份，留到下次拉起再交
  if (record.handoff) {
    if (event.credentials === 'saved') dropLegacyCredentials(account.id)
    else console.warn('[main] the runtime did not save the handed-over credentials; keeping the old copy for the next start')
    record.handoff = false
  }
  if (record.background) {
    if (!record.scopes) { checkedBackground.add(account.id); void terminateRecord(record) }
    return
  }
  if (child !== proc || currentAccount()?.id !== account.id || currentAccount()?.server.url !== account.server.url) return
  windowOwner = record
  publishReady(ready)
}

function publishReady(ready: RuntimeEndpoint): void {
  status = 'ready'; endpoint = ready
  console.log(`[main] runtime ready at ${ready.httpBase} pid=${child?.pid}`)
  capabilities?.connect(endpoint)
  onEndpoint(endpoint)
  settleReadyWaiters()
  const pendingReload = reloadWhenReady
  reloadWhenReady = null
  if (pendingReload) void reloadRuntimeCredentials(pendingReload.accountId, pendingReload.server)
}

async function start(account: Account, background = false): Promise<void> {
  if (quitting || draining || suspendedAccounts.has(account.id)) return
  const profile = profileDir(account.id)
  if (!background) {
    status = 'starting'; endpoint = null; activeAccountId = account.id; activeProfile = profile; activeServerUrl = account.server.url
  }
  // 与二进制准备并行：鸿蒙上这一步要走 Chromium 的解析器，串在 spawn 前面会白等一次
  const addresses = resolutionEnv(account.server.url)
  const idle = () => {
    if (background) return
    status = 'stopped'
    activeAccountId = null
    activeProfile = null
    activeServerUrl = null
  }
  // 二进制和密钥先拿好：拿不到（没编译、钥匙串锁定）直接把原因抛给 runtime:endpoint，不留下已激活却无人使用的浏览器运行时
  let bin: string, engine: string | undefined, dataKey: string
  try {
    bin = runtimeBin()
    engine = engineBin()
    dataKey = getDataKey(account.id)
    // 浏览器服务按账号激活；runtime 就绪后由能力连接按它的描述符注册浏览器能力
    if (!background) await activateBrowserRuntime(account.id)
  } catch (error) {
    // 没拉起来就不算在跑：状态回到停止，下次连接再试
    idle()
    throw error
  }
  const env = runtimeSpawnEnv(await addresses)
  const matches = (a: Account | null) => a?.id === account.id && a.server.url === account.server.url
  if (quitting || draining || suspendedAccounts.has(account.id) || !(background ? loggedInAccounts().some(matches) : matches(currentAccount()))) {
    if (!background) closeBrowserRuntime()
    idle()
    return
  }
  // 本机 HTTP 面的 token 由这里生成，随 init 交给运行时，页面经 runtime:endpoint 拿到它；不进日志、不落盘。
  // 版本与平台随反馈等上报进服务端；未打包的开发版统一记 dev，与设备上报的约定一致。
  const token = randomBytes(32).toString('base64url')
  // 旧版本 main 自己登录时存在 auth.json 里的 token 与网关密钥：升级后第一次拉起运行时时随 init 行交给它（它封进凭据文件），
  // 就绪后再从 auth.json 去掉；没就绪就留着，下次拉起再交。和数据密钥一样只走 stdin
  const legacy = legacyCredentials(account.id)
  const init = { type: 'init', desktopScopes: true, scheduleBackground: background, machineId: installationId(), device: {
    ...deviceIdentity(), arch: process.arch,
    locale: typeof readPrefs().locale === 'string' ? readPrefs().locale : app.getLocale(),
    system_locale: app.getSystemLocale(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    electron_version: process.versions.electron,
  }, serverUrl: account.server.url, userId: account.user.id, deviceName: deviceName(), dataKey, token, clientVersion: app.isPackaged ? app.getVersion() : 'dev', platform: 'desktop', webOrigin, ...(legacy ? { credentials: { server: account.server.url, ...legacy } } : {}) }
  const proc = spawn(bin, ['serve', '--profile-dir', profile, ...(engine ? ['--engine-bin', engine] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...env })
  const record: AccountProcess = {account, proc, token, background, port: 0, scopes: false, handoff: !!legacy, seq: 0}
  processes.set(account.id, record)
  if (!background) child = proc
  // 运行时与引擎的输出按行进日志文件并回显到控制台；init 行里的密钥不走这条路
  const stdout = runtimeOutputLogger('stdout')
  const stderr = runtimeOutputLogger('stderr')
  const startedAt = Date.now()
  let lastStderrAt: number | undefined
  proc.once('spawn', () => writeLog('info', 'main', `runtime spawned pid=${proc.pid}`))
  // 子进程暂停时也能观测。每次启动只报一次，不依赖页面发起 IPC。
  const recoverStartup = () => {
    if (record.port || processes.get(account.id) !== record || quitting || draining || suspendedAccounts.has(account.id)) return
    writeLog('warn', 'main', `runtime startup deadline exceeded pid=${proc.pid ?? 'unknown'}`)
    if (child === proc) detachWindow()
    record.retryOnExit = true
    void terminateRecord(record)
  }
  const slowStartup = setTimeout(() => {
    if (record.background && !record.port && processes.get(account.id) === record) {
      recoverStartup()
      return
    }
    if (child !== proc || status !== 'starting') return
    const now = Date.now()
    const stderrAge = lastStderrAt === undefined ? 'stderr=none' : `stderr_idle_ms=${now - lastStderrAt}`
    writeLog('warn', 'main', `runtime waiting for ready pid=${proc.pid ?? 'unknown'} elapsed_ms=${now - startedAt} ${stderrAge}`)
  }, READY_TIMEOUT_MS)
  slowStartup.unref()
  const deadline = setTimeout(recoverStartup, STARTUP_DEADLINE_MS)
  deadline.unref()
  record.clearStartup = () => { clearTimeout(slowStartup); clearTimeout(deadline) }
  proc.stderr?.on('data', (d: Buffer) => {
    if (child === proc && status === 'starting') lastStderrAt = Date.now()
    stderr.write(d)
  })
  // 运行时已经退出时再写 stdin 会 EPIPE，不算事
  proc.stdin?.on('error', () => {})
  let pending = ''
  proc.stdout?.on('data', (chunk: Buffer) => {
    pending += String(chunk)
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      onStdoutLine(record, pending.slice(0, newline), stdout)
      pending = pending.slice(newline + 1)
    }
    if (record.port) record.clearStartup?.()
  })
  let gone = false
  const onGone = (code: number | null) => {
    if (gone) return
    gone = true
    record.clearStartup?.()
    if (pending.trim()) stdout.write(pending + '\n')
    pending = ''
    stdout.flush()
    stderr.flush()
    console.log(`[main] runtime exited with code ${code} pid=${proc.pid ?? 'unknown'} signal=${proc.signalCode ?? 'none'}`)
    if (processes.get(account.id) === record) {
      processes.delete(account.id); record.pending?.()
      if (!record.background || !checkedBackground.has(account.id)) retryAccount(account.id)
    }
    if (windowOwner === record) windowOwner = null
    if (retiring.get(account.id) === record) retiring.delete(account.id)
    if (record.retryOnExit) retryAccount(account.id)
    if (record.resumeOnExit && !quitting && !draining) void reconcileAccounts().catch(logSyncFailure)
    if (child !== proc) return
    capabilities?.disconnect()
    onEndpoint(null)
    closeBrowserRuntime()
    child = null
    reloadWhenReady = null
    status = 'exited'
    endpoint = null
    clearDeviceRemoteStatus()
    // 等 ready 的连接请求立刻失败，不必等到超时；页面会按自己的节奏重连
    settleReadyWaiters(new Error(ErrorCode.runtimeExited))
  }
  // 拉不起来（二进制坏了）没有 exit 事件，只有 error：按退出处理
  proc.on('error', error => {
    console.error(`[main] runtime could not be started: ${error.message}`)
    // kill 失败也会产生 error，只有 spawn 失败才等价于从未有过进程。
    if (proc.pid === undefined) onGone(null)
  })
  proc.on('exit', code => onGone(code))
  // 启动参数经 stdin 给，不走环境变量：数据密钥不能泄漏给引擎和它拉起的子进程
  proc.stdin?.write(JSON.stringify(init) + '\n')
}

/** 优雅期过后直接强杀（Windows 上 kill 本来就是强制结束） */
function forceKill(proc: ChildProcess): void {
  try {
    proc.kill('SIGKILL')
  } catch {
    // 进程已经不在了
  }
}

function cancelBackoff(): void {
  backoff?.cancel()
  backoff = null
}

/** 意外退出后等退避时间再拉起；期间 stop() 会取消等待并返回 false */
function waitBackoff(id: string, ms: number): Promise<boolean> {
  if (backoff?.id === id) return backoff.waited
  cancelBackoff()
  let cancel!: () => void
  const waited = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      backoff = null
      resolve(true)
    }, ms)
    cancel = () => { clearTimeout(timer); resolve(false) }
  })
  backoff = { id, waited, cancel }; return waited
}

function detachWindow(): void {
  clearDeviceRemoteStatus()
  capabilities?.disconnect()
  if (endpoint) onEndpoint(null)
  closeBrowserRuntime()
  cancelBackoff()
  child = null
  status = 'stopped'
  endpoint = null
  activeAccountId = null
  activeProfile = null
  activeServerUrl = null
  reloadWhenReady = null
  settleReadyWaiters(new Error(ErrorCode.runtimeStopped))
}

function stop(grace = STOP_GRACE_MS): Promise<void> {
  if (stopping) return stopping
  const record = activeAccountId ? processes.get(activeAccountId) : undefined
  detachWindow()
  if (!record) return Promise.resolve()
  stopping = terminateRecord(record, grace).finally(() => { stopping = null })
  return stopping
}

const terminating = new Map<string, Promise<void>>()
function terminateRecord(record: AccountProcess, grace = STOP_GRACE_MS): Promise<void> {
  const {account,proc} = record
  if (processes.get(account.id) !== record) return terminating.get(account.id) ?? Promise.resolve()
  record.clearStartup?.()
  processes.delete(account.id); record.pending?.()
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve()
  retiring.set(account.id, record)
  const done = new Promise<void>((resolve) => {
    const timers: NodeJS.Timeout[] = []
    const done = () => {
      for (const timer of timers) clearTimeout(timer)
      proc.removeListener('exit', done)
      resolve()
    }
    proc.once('exit', done)
    timers.push(setTimeout(() => {
      // 等待者可以返回；retiring 与 windowOwner 不因计时器到期而释放。
      console.warn('[main] runtime did not exit in time; killing it')
      forceKill(proc)
      timers.push(setTimeout(done, STOP_KILL_MS))
    }, grace))
    // 运行时把 stdin 关闭当作宿主离开，先让引擎优雅退出；SIGTERM 同义，Windows 上没有信号（kill 即强杀），只关 stdin
    proc.stdin?.end()
    if (process.platform !== 'win32') proc.kill('SIGTERM')
  }).finally(() => { terminating.delete(account.id) })
  terminating.set(account.id, done)
  return done
}

function changeScope(record: AccountProcess, token: string): Promise<boolean | undefined> {
  record.pending?.()
  return new Promise(resolve => {
    const timer = setTimeout(() => record.pending?.(), !token && record.port ? REVOKE_TIMEOUT_MS : READY_TIMEOUT_MS)
    record.pending = work => {
      clearTimeout(timer); record.pending = undefined
      if (!token && work !== undefined && windowOwner === record) windowOwner = null
      resolve(work)
    }
    record.proc.stdin?.write(JSON.stringify({type:'desktopScope', seq:++record.seq, token}) + '\n')
  })
}

function retryAccount(id: string): void {
  if (quitting || draining || suspendedAccounts.has(id)) return
  const state = recordUnexpectedExit(failures.get(id) ?? initialRestartState(), Date.now())
  failures.set(id,state)
  if (isCircuitOpen(state, Date.now())) writeLog('warn', 'main', 'runtime repeatedly exited before ready; delaying this account restart')
  armRestoreTimer()
}

function armRestoreTimer(): void {
  clearTimeout(restoreTimer)
  const waiting = [...failures].filter(([id]) => !processes.has(id) && !retiring.has(id) && !suspendedAccounts.has(id)
    && !(id === currentAccount()?.id && windowOwner && retiring.has(windowOwner.account.id)))
  if (quitting || draining || !waiting.length) return
  const now = Date.now()
  const delay = Math.min(...waiting.map(([,state]) => restartDelayMs(state,now) ?? ((state.lastExitAt ?? now) + RESTART_COOLDOWN_MS - now)))
  restoreTimer = setTimeout(() => { void reconcileAccounts().catch(logSyncFailure) },Math.max(1,delay))
  restoreTimer.unref()
}

function logSyncFailure(error: unknown): void { console.warn('[main] account runtime sync failed:', error instanceof Error ? error.message : 'unavailable') }

async function restoreBackground(): Promise<void> {
  const accounts = loggedInAccounts()
  for (const record of processes.values()) {
    if (record.background && !accounts.some(a => a.id === record.account.id && a.server.url === record.account.server.url)) await terminateRecord(record)
  }
  for (const account of accounts) {
    if (quitting || currentAccount()?.id === account.id) continue
    if (suspendedAccounts.has(account.id) || checkedBackground.has(account.id)) { failures.delete(account.id); continue }
    if (processes.has(account.id) || retiring.has(account.id)) continue
    const state = failures.get(account.id)
    if (state && restartDelayMs(state,Date.now()) !== 0) continue
    if (!existsSync(join(profileDir(account.id),'runtime','schedules.sqlite'))) { checkedBackground.add(account.id); failures.delete(account.id); continue }
    try { await terminating.get(account.id); await start(account,true) } catch (e) { logSyncFailure(e); retryAccount(account.id) }
  }
  for (const id of failures.keys()) if (!accounts.some(a => a.id === id)) failures.delete(id)
  armRestoreTimer()
}

function requireReleased(record: AccountProcess | null | undefined): void {
  if (!record) return
  record.resumeOnExit = true
  throw new Error(ErrorCode.runtimeNotReady)
}

async function selectForeground(): Promise<void> {
  const current = currentAccount()
  if (current && child && activeAccountId === current.id && activeServerUrl === current.server.url) return
  const old = activeAccountId ? processes.get(activeAccountId) : undefined
  if (old && (old.scopes || !old.port && existsSync(join(profileDir(old.account.id),'runtime','schedules.sqlite'))) && !suspendedAccounts.has(old.account.id) && loggedInAccounts().some(a => a.id === old.account.id && a.server.url === old.account.server.url)) {
    detachWindow(); old.background = true
    const revoke = async () => {
      const ack = changeScope(old, ''), seq = old.seq
      const work = await ack
      if (work || old.seq !== seq || processes.get(old.account.id) !== old) return
      if (work === false) {
        checkedBackground.add(old.account.id)
        void terminateRecord(old) // 已确认撤权且空闲，不用让新窗口等它释放目录。
      } else await terminateRecord(old, UNRESPONSIVE_GRACE_MS)
    }
    // 启动中的进程从未向窗口公布地址；让它继续握手，不占用 B 的前台队列。
    if (!old.port && windowOwner !== old) void revoke().catch(logSyncFailure)
    else await revoke()
  } else if (activeAccountId || child) await stop(current && old ? UNRESPONSIVE_GRACE_MS : STOP_GRACE_MS)
  const account = currentAccount()
  if (quitting || draining || !account || suspendedAccounts.has(account.id)) return
  requireReleased(windowOwner ?? retiring.get(account.id))
  checkedBackground.delete(account.id)
  await terminating.get(account.id)
  const parked = processes.get(account.id)
  if (parked && parked.account.server.url === account.server.url) {
    const token = randomBytes(32).toString('base64url')
    if (await changeScope(parked,token)) {
      try { await activateBrowserRuntime(account.id) } catch (error) {await terminateRecord(parked); throw error}
      if (!quitting && !suspendedAccounts.has(account.id) && currentAccount()?.id === account.id && currentAccount()?.server.url === account.server.url && processes.get(account.id) === parked) {
        parked.background = false; parked.token = token; child = parked.proc; activeAccountId = account.id; activeProfile = profileDir(account.id); activeServerUrl = account.server.url
        if (parked.reload) { reloadWhenReady = {accountId:account.id,server:account.server.url}; parked.reload = false }
        windowOwner = parked
        publishReady({httpBase:'http://127.0.0.1:'+parked.port,token}); return
      }
      closeBrowserRuntime()
      if (processes.get(account.id) === parked && !await changeScope(parked,'')) await terminateRecord(parked)
      return
    }
    await terminateRecord(parked)
  } else if (parked) await terminateRecord(parked)
  requireReleased(retiring.get(account.id))
  const state = failures.get(account.id)
  if (state && restartDelayMs(state, Date.now()) !== 0) return
  if (!quitting && !draining && currentAccount()?.id === account.id) {
    try { await start(account) } catch (error) { retryAccount(account.id); throw error }
  }
}

/** 让运行时跟随当前账号：有账号就按它的 profile 跑，没有就停；意外退出后按退避拉起，熔断中不拉起 */
function reconcileAccounts(): Promise<void> {
  if (quitting) return Promise.resolve()
  if (draining) return draining
  transition = transition.catch(() => {}).then(async () => {
    if (quitting || draining) return
    try { await selectForeground() }
    finally { if (!quitting && !draining) await restoreBackground() }
  })
  return transition
}

export async function syncRuntimeToAccount(): Promise<void> {
  const account = currentAccount()
  await reconcileAccounts()
  if (quitting || draining || !account || currentAccount() !== account || processes.has(account.id) || suspendedAccounts.has(account.id)) return
  const state = failures.get(account.id)
  const delay = state && restartDelayMs(state, Date.now())
  // 仅连接请求等待短退避；不要用 A 的等待占住所有账号的进程切换队列。
  if (delay && await waitBackoff(account.id,delay) && currentAccount() === account) await reconcileAccounts()
}

function whenReady(): Promise<void> {
  if (status === 'ready') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: () => { clearTimeout(timer); resolve() },
      reject: (error: Error) => { clearTimeout(timer); reject(error) },
    }
    const timer = setTimeout(() => {
      const index = readyWaiters.indexOf(waiter)
      if (index >= 0) readyWaiters.splice(index, 1)
      reject(new Error(ErrorCode.runtimeNotReady))
    }, READY_TIMEOUT_MS)
    readyWaiters.push(waiter)
  })
}

/**
 * 退出登录前让运行时撤销这台设备的网关密钥与 OAuth token、删掉它的凭据文件；最多等 10 秒。
 * 返回它是否确认做完；没确认（没起来、还在启动或退避中、超时）时由 main 用数据密钥让 logout 子命令撤销。
 * 没就绪的运行时先停掉：它起来后还会把内存里的凭据写回文件，不能让它在 main 删完之后又写一份
 */
async function logoutRuntime(accountId?: string): Promise<boolean> {
  const target = accountId ?? currentAccount()?.id
  if (target) failures.delete(target)
  armRestoreTimer()
  if (!accountId) return revokeForeground()
  suspendedAccounts.add(accountId)
  cancelBackoff()
  try {
    if (activeAccountId !== accountId) return false
    return await revokeForeground(accountId)
  } finally {
    // 先释放目标账号的 profile 锁，再让 logout 子命令兜底。不能停止中途切入的账号。
    transition = transition.catch(() => {}).then(async () => {
      if (activeAccountId === accountId) await stop()
      const record = processes.get(accountId)
      if (record) await terminateRecord(record)
      await terminating.get(accountId)
    })
    await transition
  }
}

async function revokeForeground(accountId?: string): Promise<boolean> {
  const original = child
  if (!capabilities || status !== 'ready') {
    // 没起来、还在启动或崩溃退避中都停掉：不能在 main 删凭据的当口再拉起一个来读它。
    // 先取消退避，排在后面的 stop 才不用等退避到点、看着它先起一个再停
    cancelBackoff()
    transition = transition.catch(() => {}).then(() => !accountId || activeAccountId === accountId ? stop() : undefined)
    await transition
    return false
  }
  // 排空与凭据撤销分别限时；进程无响应时交给现有的离线撤销路径。
  let prepareTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      capabilities.request(M.authLogoutPrepare.name, {}),
      new Promise<never>((_, reject) => { prepareTimer = setTimeout(() => reject(new Error('timed out')), LOGOUT_TIMEOUT_MS) }),
    ])
  } catch (error) {
    console.warn('[main] runtime logout preparation failed:', error instanceof Error ? error.message : 'unavailable')
    if (child === original) await stop()
    return false
  } finally { clearTimeout(prepareTimer) }
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), LOGOUT_TIMEOUT_MS) })
  try {
    if (child !== original || accountId && (activeAccountId !== accountId || currentAccount()?.id !== accountId)) return false
    await Promise.race([capabilities.request(M.authLogout.name, {}), limit])
    return true
  } catch (error) {
    console.warn(`[main] runtime logout failed: ${(error as Error).message}`)
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 同一账号、同一地址重新登录：login 子命令已经写好凭据文件，让就绪的运行时重读，不重启、不打断正在跑的任务。
 * 还在启动的运行时读到的可能是登录前的旧文件，记下来等它就绪再补一次；没在跑的下次启动自己读
 */
async function reloadRuntimeCredentials(accountId: string, server: string): Promise<boolean> {
  const parked = processes.get(accountId)
  if (parked?.background && parked.account.server.url === server) { parked.reload = true; return true }
  if (!capabilities || activeAccountId !== accountId || activeServerUrl !== server) return false
  if (status !== 'ready') {
    if (status === 'starting' && child) {
      reloadWhenReady = { accountId, server }
      return true
    }
    return false
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), RELOAD_TIMEOUT_MS) })
  try {
    await Promise.race([capabilities.request(M.authCredentials.name, { server }), limit])
    return true
  } catch (error) {
    console.warn(`[main] runtime did not reload the credentials: ${(error as Error).message}`)
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** 后来才准备好的能力提供方（渲染能力由工作区宿主建好后加入） */
export function addCapabilityProvider(provider: CapabilityProvider): void {
  capabilities?.addProvider(provider)
}

/** main 自己向当前账号的运行时发请求（经能力连接） */
export async function runtimeRequest<T>(method: string, params: unknown): Promise<T> {
  const account = currentAccount(), selected = endpoint
  if (!capabilities || !selected || !account || activeAccountId !== account.id || activeServerUrl !== account.server.url || suspendedAccounts.has(account.id)) throw new Error(ErrorCode.runtimeUnavailable)
  const value = await capabilities.request<T>(method, params)
  if (currentAccount() !== account || endpoint !== selected) throw new Error(ErrorCode.deviceTargetChanged)
  return value
}

// runtime 的 "Invalid request" 信封本身不说明原因，原因码在 data.reason 里；跨 IPC 只保留 message，所以要转成 Error 才能到界面
export function runtimeReasonError(error: unknown): unknown {
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
  return typeof reason === 'string' && /^[a-z_]{1,80}$/.test(reason) ? new Error(reason) : error
}

const deviceWindows = new DeviceWindows()
let serverIdentity: { accountId: string; serverUrl: string; serverId: string } | null = null
const deviceConnections = new DeviceConnections(async (target, connectionId) => {
  const account = deviceAccount()
  if (!account || account.userId !== target.userId || account.serverId !== target.serverId) throw new Error(ErrorCode.deviceTargetChanged)
  const result = await runtimeRequest<DeviceTicket>(M.devicesConnect.name, { serverId: target.serverId, machineId: target.machineId, ...(connectionId ? { connectionId } : {}) })
  const after = deviceAccount()
  if (!after || after.accountId !== account.accountId || after.serverUrl !== account.serverUrl || after.serverId !== account.serverId) throw new Error(ErrorCode.deviceTargetChanged)
  return result
})
let installationMachineId: string | undefined
function installationId(): string { return installationMachineId ??= machineId() }

function deviceAccount(): DeviceAccountContext | null {
  const account = currentAccount()
  const serverId = serverIdentity?.accountId === account?.id && serverIdentity?.serverUrl === account?.server.url ? serverIdentity?.serverId : undefined
  return account ? { accountId: account.id, userId: account.user.id, serverUrl: account.server.url, machineId: installationId(), machineName: deviceName(), ...(serverId ? { serverId } : {}) } : null
}

export async function runtimeDevices(sender: WebContents): Promise<DeviceDirectory> {
  const account = deviceAccount()
  const result = await accountRuntimeRequest<DeviceDirectory>(sender, M.devicesList.name, {})
  if (!account || deviceAccount()?.accountId !== account.accountId || deviceAccount()?.serverUrl !== account.serverUrl) throw new Error(ErrorCode.deviceTargetChanged)
  if (result.serverId) {
    if (serverIdentity && serverIdentity.serverId !== result.serverId) { deviceConnections.clear(); deviceWindows.invalidate(); onDeviceScopeChanged() }
    serverIdentity = { accountId: account.accountId, serverUrl: account.serverUrl, serverId: result.serverId }
  }
  const localMachineId = account.machineId.toLowerCase()
  return { ...result, devices: result.devices.map(value => ({ ...value, target: { ...value.target, transport: value.target.machineId === localMachineId ? 'local' : 'relay' } })) }
}

export function bindRuntimeTarget(sender: WebContents, target: DeviceTarget): void {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  deviceWindows.bind(sender, account, target)
}
export function releaseRuntimeTarget(sender: WebContents): void {
  const binding = deviceWindows.lookup(sender)
  if (binding?.target?.transport === 'relay') deviceConnections.release(binding.target)
  deviceWindows.release(sender)
}
export function runtimeTarget(sender: WebContents): Readonly<DeviceTarget> | null {
  const binding = deviceWindows.lookup(sender)
  if (binding?.target?.transport !== 'relay') {
    const account = deviceAccount()
    if (!account) return null
    try {
      return deviceWindows.capture(sender, account).target
    } catch (error) {
      // 这个函数挂在每个 IPC 通道前面，抛错会让整个界面不可用（诊断页、账号、浏览器一起报错）。
      // 退回没有远程绑定的本机入口（旧服务端的行为）：远程连接本身拿不到 target，仍不可用。
      // 设备名为空曾让这里整片失败，日志留一条就够定位。
      writeLog('warn', 'main', `device scope unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  return binding.target
}

/** 原生传输捕获固定目标；每次读取和发放新票据前后复核账号与主 frame。 */
export function captureRemoteRuntime(sender: WebContents) {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const binding = deviceWindows.capture(sender, account), frame = captureMainFrame(sender)
  if (binding.target?.transport !== 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  const assertCurrent = () => {
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    if (!mainFrameAlive(sender, frame)) throw new Error(ErrorCode.invalidSender)
  }
  assertCurrent()
  return { target: { ...binding.target }, serverUrl: account.serverUrl, profile: profileDir(account.accountId), assertCurrent, endpoint: async () => {
    assertCurrent()
    const endpoint = await readyRuntime(sender)
    assertCurrent()
    return endpoint
  } }
}

/** 页面要连运行时：等待前后核对同一工作台、账号与设备，不能把迟到凭据交给另一个目标。 */
async function readyRuntime(sender: WebContents, rejectedToken?: string): Promise<RuntimeEndpoint> {
  const account = deviceAccount()
  const binding = account ? deviceWindows.capture(sender, account) : null
  const frame = captureMainFrame(sender)
  // 远程窗口的票据必须由目标连接提供方取得，不能落到本机 token 分支。
  if (binding?.target?.transport === 'relay') {
    const oldOwner = () => windowOwner && (windowOwner.proc !== child || windowOwner.account.id !== account?.accountId || windowOwner.account.server.url !== account?.serverUrl) ? windowOwner : null
    if (oldOwner()) await reconcileAccounts()
    requireReleased(oldOwner())
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    const remote = await deviceConnections.get(binding.target, rejectedToken).catch(error => { throw runtimeReasonError(error) })
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    if (!mainFrameAlive(sender, frame)) throw new Error(ErrorCode.invalidSender)
    return remote
  }
  await syncRuntimeToAccount()
  if (!account || !binding) throw new Error(ErrorCode.noActiveAccount)
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  // 熔断中不拉起；页面按这个错误文本提示用户，稍后再试
  if (!child) throw new Error(runtimeFailed() ? ErrorCode.runtimeFailed : currentAccount() ? ErrorCode.runtimeExited : ErrorCode.noActiveAccount)
  await whenReady()
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  if (!child || status !== 'ready' || !endpoint || sender.isDestroyed()) throw new Error(ErrorCode.runtimeUnavailable)
  if (!mainFrameAlive(sender, frame)) throw new Error(ErrorCode.invalidSender)
  if (suspendedAccounts.has(account.accountId) || activeAccountId !== account.accountId || activeServerUrl !== account.serverUrl) throw new Error(ErrorCode.deviceTargetChanged)
  return endpoint
}

/** 烟测收尾用：停掉运行时子进程，不改变退出状态；正常退出由 before-quit 处理 */
export function stopRuntime(): Promise<void> {
  if (draining) return draining
  failures.clear()
  clearTimeout(restoreTimer)
  const foreground = stop()
  // 退出时不等尚未返回的 DNS 或浏览器激活：start 在 spawn 前会检查 quitting。
  const startup = quitting ? Promise.resolve() : transition.catch(() => {})
  for (const record of retiring.values()) { record.retryOnExit = false; record.resumeOnExit = false }
  draining = Promise.all([startup, foreground, ...Array.from(processes.values(), record => terminateRecord(record)), ...terminating.values()])
    .then(() => {}).finally(() => { draining = null })
  return draining
}

/** 本机宿主操作也要检查窗口、账号、进程与主 frame；不采用迟到的旧账号结果。 */
export async function captureLocalRuntime(sender: WebContents) {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const binding = deviceWindows.capture(sender, account), frame = captureMainFrame(sender)
  if (binding.target?.transport === 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  const selected = await readyRuntime(sender), runtimeProcess = child
  const assertCurrent = () => {
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    if (!mainFrameAlive(sender, frame) || child !== runtimeProcess || endpoint !== selected) throw new Error(ErrorCode.deviceTargetChanged)
  }
  assertCurrent()
  return { assertCurrent, request: async <T>(method: string, params: unknown) => {
    assertCurrent()
    const result = await runtimeRequest<T>(method, params)
    assertCurrent()
    return result
  } }
}

export async function localRuntimeRequest<T>(sender: WebContents, method: string, params: unknown): Promise<T> {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const binding = deviceWindows.capture(sender, account)
  if (binding.target?.transport === 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  const frame = captureMainFrame(sender)
  const selected = await readyRuntime(sender)
  const runtimeProcess = child
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  const result = await runtimeRequest<T>(method, params)
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  if (!mainFrameAlive(sender, frame)) throw new Error(ErrorCode.invalidSender)
  if (child !== runtimeProcess || endpoint !== selected) throw new Error(ErrorCode.deviceTargetChanged)
  return result
}

/** 应用级请求使用控制端身份；工作台的远程连接不参与，也不向 renderer 发放本机能力凭据。 */
export async function accountRuntimeRequest<T>(sender: WebContents, method: string, params: unknown): Promise<T> {
  const account = currentAccount(), frame = captureMainFrame(sender)
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const assertCurrent = () => {
    const current = currentAccount()
    if (current !== account || !mainFrameAlive(sender, frame)) throw new Error(ErrorCode.deviceTargetChanged)
  }
  await syncRuntimeToAccount()
  assertCurrent()
  if (!child) throw new Error(runtimeFailed() ? ErrorCode.runtimeFailed : ErrorCode.runtimeUnavailable)
  await whenReady()
  assertCurrent()
  if (!child || status !== 'ready' || !endpoint || activeAccountId !== account.id || activeServerUrl !== account.server.url) throw new Error(ErrorCode.deviceTargetChanged)
  const runtimeProcess = child, selected = endpoint
  const result = await runtimeRequest<T>(method, params)
  assertCurrent()
  if (child !== runtimeProcess || endpoint !== selected) throw new Error(ErrorCode.deviceTargetChanged)
  return result
}

export function setupRuntime(options: { webOrigin: string; WebSocket?: typeof WebSocket; browserControl?: boolean }): void {
  webOrigin = options.webOrigin
  const host = capabilities = new CapabilityHost({
    WebSocket: options.WebSocket ?? WebSocket,
    name: 'monkeyai-desktop',
    providers: options.browserControl === false ? [] : [browserCapability(browserService, app.getVersion())],
    // runtime 删会话时广播给所有连接：收掉这个会话的终端与预览
    onSessionDeleted: sessionId => { if (activeAccountId) onSessionDeleted(activeAccountId, sessionId) },
    onDeviceRemoteChanged: () => { void refreshDeviceRemoteStatus() },
    log: line => console.warn(line),
  })
  setBrowserCapabilityListener(() => host.refresh('browser'))
  setAccountChangeListener(() => {
    if (backoff?.id !== currentAccount()?.id) cancelBackoff()
    clearDeviceRemoteStatus()
    deviceWindows.invalidate(); deviceConnections.clear(); serverIdentity = null; onDeviceScopeChanged()
    void syncRuntimeToAccount().then(refreshDeviceRemoteStatus).catch(logSyncFailure)
  })
  setBeforeAccountUpdate(accountId => {
    failures.delete(accountId)
    if (backoff?.id === accountId) cancelBackoff()
    suspendedAccounts.add(accountId)
    deviceWindows.invalidate()
    deviceConnections.clear(); serverIdentity = null; onDeviceScopeChanged()
    // 这个账号的运行时正在退避等待重启时也一样：取消它，别让它先起来再被停
    if (activeProfile === profileDir(accountId)) cancelBackoff()
    transition = transition.catch(() => {}).then(async () => {
      if (activeProfile === profileDir(accountId)) await stop()
      else { const parked = processes.get(accountId); if (parked) await terminateRecord(parked) }
      await terminating.get(accountId)
      if (retiring.has(accountId)) throw new Error(ErrorCode.runtimeNotReady)
    })
    return transition
  }, id => {
    suspendedAccounts.delete(id)
    checkedBackground.delete(id)
    void syncRuntimeToAccount().catch(logSyncFailure)
  })
  setLogoutHook(logoutRuntime)
  setReloadCredentialsHook(reloadRuntimeCredentials)
  // 页面要运行时的本机 HTTP 面：token 只交给我们自己窗口的主 frame（handle 已校验来源）
  handle('runtime:endpoint', args => [args[0] === undefined ? undefined : text(args[0], ErrorCode.invalidDeviceTicket, 256)] as [string | undefined], (event, rejectedToken) => readyRuntime(event.sender, rejectedToken))
  // 退出前等运行时退干净：它是普通子进程，不像 utilityProcess 那样随主进程一起没；stop 最多等 13 秒
  let waitingForQuit = false
  app.on('before-quit', event => {
    quitting = true
    clearTimeout(restoreTimer); cancelBackoff()
    if (!child && !stopping && !processes.size && !terminating.size) {
      void stopRuntime()
      return
    }
    event.preventDefault()
    if (waitingForQuit) return
    waitingForQuit = true
    void stopRuntime().finally(() => app.quit())
  })
}
