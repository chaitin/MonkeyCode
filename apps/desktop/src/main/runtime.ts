/**
 * [INPUT]: 依赖账号索引、设备偏好、工作台目标绑定、子进程监督与装配入口提供的 WebSocket。
 * [OUTPUT]: 提供含更新暂停与恢复的运行时生命周期、固定页面端点、账号业务代理与原生传输作用域；握手失败重验票据，账号变化清空凭据。
 * [POS]: Electron 到 Go runtime 的宿主生命周期；停止请求共用收尾，退出期间禁止重新启动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { hostname, release } from 'node:os'
import { join } from 'node:path'
import { machineId, readPrefs } from './prefs'
import { DeviceWindows, type DeviceAccountContext } from './device-windows'
import { DeviceConnections } from './device-connections'
import { app, type WebContents } from 'electron'
import { currentAccount, dropLegacyCredentials, getDataKey, legacyCredentials, profileDir, setAccountChangeListener, setBeforeAccountUpdate, setLogoutHook, setReloadCredentialsHook } from './accounts'
import { handle, text } from './ipc'
import { runtimeOutputLogger, writeLog } from './logging'
import { OHOS_BIN_DIR, engineBin, runtimeBin } from './runtime-bin'
import { runtimeSpawnEnv } from './runtime-env'
import { initialRestartState, isCircuitOpen, recordReady, recordUnexpectedExit, restartDelayMs, type RestartState } from './restart-policy'
import type { Account } from '@monkeyai/host-bridge'
import type { RuntimeEndpoint, DeviceTarget, DeviceDirectory, DeviceTicket } from '@monkeyai/protocol'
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
let onDeviceRemoteChanged: () => void = () => {}
export function setDeviceRemoteChangedListener(listener: () => void): void { onDeviceRemoteChanged = listener }
let onDeviceScopeChanged: () => void = () => {}
export function setDeviceScopeChangedListener(listener: () => void): void { onDeviceScopeChanged = listener }

// 运行时监督：按当前账号的 profile 目录拉起 Go 内核 `monkeyai-runtime serve`（docs/RUNTIME-ARCHITECTURE.md 第 5 节），账号切换时重启。
// 与运行时之间只有启动时的一来一回：init 行（参数、数据密钥、本机连接 token）经 stdin 交过去，它起好本机 HTTP 面后在 stdout 报
// {"event":"ready","port"}。之后页面与 main 都经它的本机 HTTP 面用 WebSocket 连 /acp，地址与 token 由 runtime:endpoint 交给页面，
// main 以能力进程身份连上去（@monkeyai/capability-kit 的 CapabilityHost）。
// 意外退出后按指数退避重新拉起，连续失败进入熔断；停止时关 stdin（运行时视同宿主离开）并优雅等待，过期强杀，保证同一 profile 只有一个运行时。
// 二进制的位置见 runtime-bin.ts。

/**
 * 鸿蒙的发行版系统信息：`distributionOSName` 与 `incrementalVersion`。
 *
 * node:os 在鸿蒙上只能给内核版本（4.19.x），Electron 的 process.getSystemVersion() 走的也是
 * OH_GetDistributionOSVersion（发行版版本，拿不到增量构建号）。所以要读这两个字段只能用
 * SystemCapability.Startup.SystemInfo 的 C API，由随包的 deviceinfo.node 暴露。
 *
 * 两层回退：C API 找不到符号时模块返回空串，这里再兜底成 openharmony；
 * 上报字段不该因为设备信息读不到而中断启动，所以失败只记日志。
 */
function ohosOsInfo(): { osName: string; incrementalVersion: string } {
  try {
    const { osInfo } = require(join(OHOS_BIN_DIR, 'deviceinfo.node')) as { osInfo: () => { osName?: string; incrementalVersion?: string } }
    const info = osInfo()
    // distributionOSName 只在配置了 ISV 的发行版上非空；空串时用 openharmony 兜底，
    // 两者都转小写，和历史上报值（macos / windows / linux）保持同一种风格。
    const osName = (info.osName?.trim() || 'openharmony').toLowerCase()
    const incrementalVersion = info.incrementalVersion?.trim() ?? ''
    writeLog('info', 'main', `鸿蒙系统信息：platform=${osName} os_version=${incrementalVersion || '(空)'}`)
    return { osName, incrementalVersion }
  } catch (error) {
    writeLog('warn', 'main', `读取鸿蒙系统信息失败，上报将使用默认值：${String(error)}`)
    return { osName: 'openharmony', incrementalVersion: '' }
  }
}

/** 上报给服务端的 device 字段；鸿蒙用发行版名称与增量版本，其余平台沿用原有的映射 */
function deviceIdentity(): { platform: string; os_version: string } {
  if ((process.platform as string) === 'ohos') {
    const { osName, incrementalVersion } = ohosOsInfo()
    return { platform: osName, os_version: incrementalVersion || 'unknown' }
  }
  return {
    platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
    os_version: release(),
  }
}

export type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'exited'

/** 优雅退出预算；运行时自身的 shutdown 上限必须严格小于它 */
const STOP_GRACE_MS = 10_000
/** 强杀后等待 exit 事件的上限 */
const STOP_KILL_MS = 3_000
const READY_TIMEOUT_MS = 20_000
const LOGOUT_TIMEOUT_MS = 10_000
/** 重新登录后让运行时重读凭据（它顺手刷新目录，要走网络）的上限 */
const RELOAD_TIMEOUT_MS = 15_000

let child: ChildProcess | null = null
/** 这次拉起的 init 行里交接了 auth.json 的旧凭据的账号；就绪后去掉它们 */
let handoff: string | null = null
let status: RuntimeStatus = 'stopped'
let activeProfile: string | null = null
let activeServerUrl: string | null = null
let transition: Promise<void> = Promise.resolve()
let stopping: Promise<void> | null = null
let quitting = false
let updatePaused = false
let restart: RestartState = initialRestartState()
let backoff: { cancel: () => void } | null = null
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

/** 连续启动失败后的熔断：期间不再拉起运行时，连接请求直接失败 */
export function runtimeFailed(): boolean {
  return isCircuitOpen(restart, Date.now())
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
function onStdoutLine(proc: ChildProcess, token: string, raw: string, logger: Logger): void {
  const line = raw.trim()
  if (!line) return
  let event: { event?: unknown; port?: unknown; version?: unknown; reason?: unknown; credentials?: unknown } | null = null
  if (line.startsWith('{')) {
    try { event = JSON.parse(line) } catch { event = null }
  }
  if (!event || event.event !== 'ready') {
    // 起不来的原因（例如 profile 被还没退干净的旧运行时占着：profile_locked）进控制台；进程退出后按退避重试
    if (event?.event === 'error' && child === proc) console.error(`[main] runtime refused to start: ${typeof event.reason === 'string' ? event.reason : 'unknown'}`)
    logger.write(line + '\n')
    return
  }
  // 同一账号改地址时旧进程可能仍在退出，它的状态行不再算数
  if (child !== proc) return
  const ready = runtimeEndpoint(event.port, token)
  if (!ready) {
    // 页面和 main 只经本机 HTTP 面连运行时：报不出端口就当它没起来，按崩溃处理
    console.error('[main] runtime reported ready without a usable port; restarting it')
    forceKill(proc)
    return
  }
  status = 'ready'
  endpoint = ready
  // 启动成功：连续失败计数清零，之后的崩溃从第一级退避重新开始
  restart = recordReady()
  // 旧凭据只有运行时确认写进了自己的凭据文件（ready 里 credentials 为 saved）才从 auth.json 去掉；
  // 没写进去（磁盘满、权限不对）时它只在内存里，删掉旧副本就丢了唯一能持久恢复登录的那份，留到下次拉起再交
  if (handoff !== null) {
    if (event.credentials === 'saved') dropLegacyCredentials(handoff)
    else console.warn('[main] the runtime did not save the handed-over credentials; keeping the old copy for the next start')
    handoff = null
  }
  // 端口可以进日志，token 不行
  console.log(`[main] runtime ${typeof event.version === 'string' && event.version ? event.version + ' ' : ''}ready at ${endpoint.httpBase}`)
  capabilities?.connect(endpoint)
  onEndpoint(endpoint)
  settleReadyWaiters()
  const pendingReload = reloadWhenReady
  reloadWhenReady = null
  if (pendingReload) void reloadRuntimeCredentials(pendingReload.accountId, pendingReload.server)
}

async function start(account: Account): Promise<void> {
  const profile = profileDir(account.id)
  status = 'starting'
  endpoint = null
  activeAccountId = account.id
  activeProfile = profile
  activeServerUrl = account.server.url
  const idle = () => {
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
    await activateBrowserRuntime(account.id)
  } catch (error) {
    // 没拉起来就不算在跑：状态回到停止，下次连接再试
    idle()
    throw error
  }
  if (quitting || updatePaused || currentAccount()?.id !== account.id || currentAccount()?.server.url !== account.server.url) { closeBrowserRuntime(); idle(); return }
  // 本机 HTTP 面的 token 由这里生成，随 init 交给运行时，页面经 runtime:endpoint 拿到它；不进日志、不落盘。
  // 版本与平台随反馈等上报进服务端；未打包的开发版统一记 dev，与设备上报的约定一致。
  const token = randomBytes(32).toString('base64url')
  // 旧版本 main 自己登录时存在 auth.json 里的 token 与网关密钥：升级后第一次拉起运行时时随 init 行交给它（它封进凭据文件），
  // 就绪后再从 auth.json 去掉；没就绪就留着，下次拉起再交。和数据密钥一样只走 stdin
  const legacy = legacyCredentials(account.id)
  handoff = legacy ? account.id : null
  const init = { type: 'init', machineId: installationId(), device: {
    ...deviceIdentity(), arch: process.arch,
    locale: typeof readPrefs().locale === 'string' ? readPrefs().locale : app.getLocale(),
    system_locale: app.getSystemLocale(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    electron_version: process.versions.electron,
  }, serverUrl: account.server.url, userId: account.user.id, deviceName: hostname(), dataKey, token, clientVersion: app.isPackaged ? app.getVersion() : 'dev', platform: 'desktop', webOrigin, ...(legacy ? { credentials: { server: account.server.url, ...legacy } } : {}) }
  const proc = spawn(bin, ['serve', '--profile-dir', profile, ...(engine ? ['--engine-bin', engine] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...runtimeSpawnEnv() })
  child = proc
  // 运行时与引擎的输出按行进日志文件并回显到控制台；init 行里的密钥不走这条路
  const stdout = runtimeOutputLogger('stdout')
  const stderr = runtimeOutputLogger('stderr')
  proc.stderr?.on('data', (d: Buffer) => stderr.write(d))
  // 运行时已经退出时再写 stdin 会 EPIPE，不算事
  proc.stdin?.on('error', () => {})
  let pending = ''
  proc.stdout?.on('data', (chunk: Buffer) => {
    pending += String(chunk)
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      onStdoutLine(proc, token, pending.slice(0, newline), stdout)
      pending = pending.slice(newline + 1)
    }
  })
  let gone = false
  const onGone = (code: number | null) => {
    if (gone) return
    gone = true
    if (pending.trim()) stdout.write(pending + '\n')
    pending = ''
    stdout.flush()
    stderr.flush()
    console.log(`[main] runtime exited with code ${code}`)
    if (child !== proc) return
    capabilities?.disconnect()
    onEndpoint(null)
    closeBrowserRuntime()
    child = null
    reloadWhenReady = null
    status = 'exited'
    endpoint = null
    restart = recordUnexpectedExit(restart, Date.now())
    // 等 ready 的连接请求立刻失败，不必等到超时；页面会按自己的节奏重连
    settleReadyWaiters(new Error(ErrorCode.runtimeExited))
    if (isCircuitOpen(restart, Date.now())) console.error(`[main] runtime exited ${restart.failures} times in a row; pausing restarts`)
  }
  // 拉不起来（二进制坏了）没有 exit 事件，只有 error：按退出处理
  proc.on('error', error => {
    console.error(`[main] runtime could not be started: ${error.message}`)
    onGone(null)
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
function waitBackoff(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      backoff = null
      resolve(true)
    }, ms)
    backoff = { cancel: () => { clearTimeout(timer); resolve(false) } }
  })
}

function stop(): Promise<void> {
  // child 在收尾开始时就置空；重复停止必须等同一进程真正结束。
  if (stopping) return stopping
  capabilities?.disconnect()
  if (endpoint) onEndpoint(null)
  closeBrowserRuntime()
  cancelBackoff()
  const proc = child
  child = null
  status = 'stopped'
  endpoint = null
  activeAccountId = null
  activeProfile = null
  activeServerUrl = null
  reloadWhenReady = null
  settleReadyWaiters(new Error(ErrorCode.runtimeStopped))
  if (!proc) return Promise.resolve()
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve()
  stopping = new Promise<void>((resolve) => {
    const timers: NodeJS.Timeout[] = []
    const done = () => {
      for (const timer of timers) clearTimeout(timer)
      resolve()
    }
    proc.once('exit', done)
    timers.push(setTimeout(() => {
      // 优雅期用完仍没退出（引擎假死）：强杀，再等一次 exit，绝不在旧进程还活着时启动新的
      console.warn('[main] runtime did not exit in time; killing it')
      forceKill(proc)
      timers.push(setTimeout(done, STOP_KILL_MS))
    }, STOP_GRACE_MS))
    // 运行时把 stdin 关闭当作宿主离开，先让引擎优雅退出；SIGTERM 同义，Windows 上没有信号（kill 即强杀），只关 stdin
    proc.stdin?.end()
    if (process.platform !== 'win32') proc.kill('SIGTERM')
  }).finally(() => { stopping = null })
  return stopping
}

/** 让运行时跟随当前账号：有账号就按它的 profile 跑，没有就停；意外退出后按退避拉起，熔断中不拉起 */
export function syncRuntimeToAccount(): Promise<void> {
  if (quitting || updatePaused) return Promise.resolve()
  transition = transition.catch(() => {}).then(async () => {
    if (quitting || updatePaused) return
    const account = currentAccount()
    const wanted = account ? profileDir(account.id) : null
    if (wanted === activeProfile && account?.server.url === activeServerUrl && child) return
    await stop()
    if (quitting || updatePaused || !currentAccount()) return
    const delay = restartDelayMs(restart, Date.now())
    if (delay === null) return
    if (delay > 0) {
      console.log(`[main] runtime restart in ${delay}ms after ${restart.failures} consecutive exit(s)`)
      if (!(await waitBackoff(delay))) return
    }
    const latest = currentAccount()
    if (!quitting && !updatePaused && latest) await start(latest)
  })
  return transition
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
async function logoutRuntime(): Promise<boolean> {
  if (!capabilities || status !== 'ready') {
    // 没起来、还在启动或崩溃退避中都停掉：不能在 main 删凭据的当口再拉起一个来读它。
    // 先取消退避，排在后面的 stop 才不用等退避到点、看着它先起一个再停
    cancelBackoff()
    transition = transition.catch(() => {}).then(() => stop())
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
    await stop()
    return false
  } finally { clearTimeout(prepareTimer) }
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), LOGOUT_TIMEOUT_MS) })
  try {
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
  if (!capabilities || !endpoint) throw new Error(ErrorCode.runtimeUnavailable)
  return capabilities.request<T>(method, params)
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
  return account ? { accountId: account.id, userId: account.user.id, serverUrl: account.server.url, machineId: installationId(), machineName: hostname(), ...(serverId ? { serverId } : {}) } : null
}

export async function runtimeDevices(sender: WebContents): Promise<DeviceDirectory> {
  const account = deviceAccount()
  const result = await accountRuntimeRequest<DeviceDirectory>(sender, M.devicesList.name, {})
  if (!account || deviceAccount()?.accountId !== account.accountId || deviceAccount()?.serverUrl !== account.serverUrl) throw new Error(ErrorCode.deviceTargetChanged)
  if (result.serverId) {
    if (serverIdentity && serverIdentity.serverId !== result.serverId) { deviceConnections.clear(); deviceWindows.invalidate(); onDeviceScopeChanged() }
    serverIdentity = { accountId: account.accountId, serverUrl: account.serverUrl, serverId: result.serverId }
  }
  return { ...result, devices: result.devices.map(value => ({ ...value, target: { ...value.target, transport: value.target.machineId === account.machineId ? 'local' : 'relay' } })) }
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
    return account ? deviceWindows.capture(sender, account).target : null
  }
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  return binding.target
}

/** 原生传输捕获固定目标；每次读取和发放新票据前后复核账号与主 frame。 */
export function captureRemoteRuntime(sender: WebContents) {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const binding = deviceWindows.capture(sender, account), frame = sender.mainFrame
  if (binding.target?.transport !== 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  const assertCurrent = () => {
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    if (sender.isDestroyed() || sender.mainFrame !== frame || frame.isDestroyed()) throw new Error(ErrorCode.invalidSender)
  }
  assertCurrent()
  return { target: { ...binding.target }, profile: profileDir(account.accountId), assertCurrent, endpoint: async () => {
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
  const frame = sender.mainFrame
  // 远程窗口的票据必须由目标连接提供方取得，不能落到本机 token 分支。
  if (binding?.target?.transport === 'relay') {
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    const remote = await deviceConnections.get(binding.target, rejectedToken)
    deviceWindows.assertCurrent(sender, binding, deviceAccount())
    if (sender.isDestroyed() || sender.mainFrame !== frame || frame.isDestroyed()) throw new Error(ErrorCode.invalidSender)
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
  if (sender.mainFrame !== frame || frame.isDestroyed()) throw new Error(ErrorCode.invalidSender)
  if (activeAccountId !== account.accountId || activeServerUrl !== account.serverUrl) throw new Error(ErrorCode.deviceTargetChanged)
  return endpoint
}

/** 安装前暂停并回收运行时；失败时由更新器释放暂停，恢复当前账号。 */
export async function pauseRuntimeForUpdate(): Promise<() => void> {
  if (quitting || updatePaused) throw new Error(ErrorCode.runtimeUnavailable)
  updatePaused = true
  try { await stop() } catch (error) { updatePaused = false; throw error }
  let released = false
  return () => {
    if (released) return
    released = true
    updatePaused = false
    if (!quitting) void syncRuntimeToAccount()
  }
}

/** 本机宿主操作也要检查窗口、账号、进程与主 frame；不采用迟到的旧账号结果。 */
export async function localRuntimeRequest<T>(sender: WebContents, method: string, params: unknown): Promise<T> {
  const account = deviceAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const binding = deviceWindows.capture(sender, account)
  if (binding.target?.transport === 'relay') throw new Error(ErrorCode.remoteHostUnsupported)
  const frame = sender.mainFrame
  const selected = await readyRuntime(sender)
  const runtimeProcess = child
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  const result = await runtimeRequest<T>(method, params)
  deviceWindows.assertCurrent(sender, binding, deviceAccount())
  if (sender.isDestroyed() || sender.mainFrame !== frame || frame.isDestroyed()) throw new Error(ErrorCode.invalidSender)
  if (child !== runtimeProcess || endpoint !== selected) throw new Error(ErrorCode.deviceTargetChanged)
  return result
}

/** 应用级请求使用控制端身份；工作台的远程连接不参与，也不向 renderer 发放本机能力凭据。 */
export async function accountRuntimeRequest<T>(sender: WebContents, method: string, params: unknown): Promise<T> {
  const account = currentAccount(), frame = sender.mainFrame
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const assertCurrent = () => {
    const current = currentAccount()
    if (current !== account || sender.isDestroyed() || sender.mainFrame !== frame || frame.isDestroyed()) throw new Error(ErrorCode.deviceTargetChanged)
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
    onDeviceRemoteChanged: () => onDeviceRemoteChanged(),
    log: line => console.warn(line),
  })
  setBrowserCapabilityListener(() => host.refresh('browser'))
  setAccountChangeListener(() => { deviceWindows.invalidate(); deviceConnections.clear(); serverIdentity = null; onDeviceScopeChanged(); void syncRuntimeToAccount() })
  setBeforeAccountUpdate(accountId => {
    deviceWindows.invalidate()
    deviceConnections.clear(); serverIdentity = null; onDeviceScopeChanged()
    // 这个账号的运行时正在退避等待重启时也一样：取消它，别让它先起来再被停
    if (activeProfile === profileDir(accountId)) cancelBackoff()
    transition = transition.catch(() => {}).then(async () => {
      if (activeProfile === profileDir(accountId)) await stop()
    })
    return transition
  })
  setLogoutHook(logoutRuntime)
  setReloadCredentialsHook(reloadRuntimeCredentials)
  // 页面要运行时的本机 HTTP 面：token 只交给我们自己窗口的主 frame（handle 已校验来源）
  handle('runtime:endpoint', args => [args[0] === undefined ? undefined : text(args[0], ErrorCode.invalidDeviceTicket, 256)] as [string | undefined], (event, rejectedToken) => readyRuntime(event.sender, rejectedToken))
  // 退出前等运行时退干净：它是普通子进程，不像 utilityProcess 那样随主进程一起没；stop 最多等 13 秒
  let waitingForQuit = false
  app.on('before-quit', event => {
    quitting = true
    if (!child && !stopping) {
      void stop()
      return
    }
    event.preventDefault()
    if (waitingForQuit) return
    waitingForQuit = true
    void stop().finally(() => app.quit())
  })
}
