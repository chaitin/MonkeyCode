import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import runtimeEntry from '@monkeyai/runtime?modulePath'
import { currentAccount, ensureAccessToken, getDataKey, getGatewayKey, saveGatewayKey, profileDir, setAccountChangeListener, setBeforeAccountUpdate, setLogoutHook } from './accounts'
import { handle, liveWindows, none, text } from './ipc'
import { runtimeOutputLogger } from './logging'
import { resourcesDir } from './paths'
import { runtimeDebugArguments } from './runtime-debug'
import { initialRestartState, isCircuitOpen, recordReady, recordUnexpectedExit, restartDelayMs, type RestartState } from './restart-policy'
import type { Account } from '@monkeyai/host-bridge'
import type { GatewayKey, RuntimeEndpoint } from '@monkeyai/protocol'
import { ErrorCode } from '@monkeyai/protocol'
import { activateBrowserRuntime, browserService, closeBrowserRuntime, setBrowserCapabilityListener } from './browser/setup'
import { browserCapability } from './browser/capability'
import { CapabilityHost, type CapabilityProvider } from './capabilities/host'

let onSessionDeleted: (accountId: string, sessionId: string) => void = () => {}
export function setSessionDeletedListener(listener: typeof onSessionDeleted): void { onSessionDeleted = listener }

// 运行时监督：按当前账号的 profile 目录拉起 packages/runtime（utilityProcess），账号切换时重启。
// 页面优先用 WebSocket 直连运行时的本机 HTTP 面，地址与 token 由 runtime:endpoint 交给页面；
// 运行时没起 HTTP 面或页面连不上时，页面再要 MessagePort：一对端口，一头给运行时、一头给页面。
// 意外退出后按指数退避重新拉起，连续失败进入熔断；停止时优雅等待后强杀，保证同一 profile 只有一个运行时。
// 引擎二进制：打包后在 Resources/bin/ohmyagent，开发时由运行时按 PATH 查找（或 MONKEYAI_OHMYAGENT_BIN）。

export type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'exited'

/** 优雅退出预算；运行时自身的 shutdown 上限必须严格小于它 */
const STOP_GRACE_MS = 10_000
/** 强杀后等待 exit 事件的上限 */
const STOP_KILL_MS = 3_000
const READY_TIMEOUT_MS = 20_000

let child: UtilityProcess | null = null
let status: RuntimeStatus = 'stopped'
let activeProfile: string | null = null
let activeServerUrl: string | null = null
let transition: Promise<void> = Promise.resolve()
let restart: RestartState = initialRestartState()
let backoff: { cancel: () => void } | null = null
/** 就绪的运行时报来的本机 HTTP 面；没有时页面走 MessagePort */
let endpoint: RuntimeEndpoint | null = null
/** 页面来源，运行时的 HTTP 面只放行它 */
let webOrigin = ''
/** main 作为能力进程连 runtime：注册浏览器能力，应答会话生命周期 */
let capabilities: CapabilityHost | null = null
const readyWaiters: { resolve: () => void; reject: (error: Error) => void }[] = []

export function runtimeStatus(): RuntimeStatus {
  return status
}

/** 连续启动失败后的熔断：期间不再拉起运行时，连接请求直接失败 */
export function runtimeFailed(): boolean {
  return isCircuitOpen(restart, Date.now())
}

function designExpertDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'design-expert') : join(app.getAppPath(), '../../packages/design-expert')
}

function engineBin(): string | undefined {
  if (process.env.MONKEYAI_OHMYAGENT_BIN) return process.env.MONKEYAI_OHMYAGENT_BIN
  const name = process.platform === 'win32' ? 'ohmyagent.exe' : 'ohmyagent'
  // 打包后在 Resources/bin；开发时用 scripts/engine.mjs 编到 resources/bin/<os>-<arch> 的那份，都没有才回退 PATH
  const osName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform
  const candidate = app.isPackaged ? join(process.resourcesPath, 'bin', name) : join(resourcesDir, 'bin', `${osName}-${process.arch}`, name)
  return existsSync(candidate) ? candidate : undefined
}

function settleReadyWaiters(error?: Error): void {
  for (const waiter of readyWaiters.splice(0)) error ? waiter.reject(error) : waiter.resolve()
}

/** ready 消息里的本机 HTTP 面；格式不对按没有处理 */
function runtimeEndpoint(http: unknown): RuntimeEndpoint | null {
  const { port, token } = (http ?? {}) as { port?: unknown; token?: unknown }
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token) return null
  return { httpBase: `http://127.0.0.1:${port}`, token }
}

async function start(account: Account): Promise<void> {
  const profile = profileDir(account.id)
  status = 'starting'
  endpoint = null
  activeProfile = profile
  activeServerUrl = account.server.url
  const bin = engineBin()
  const execArgv = runtimeDebugArguments(app.isPackaged, process.env.MONKEYAI_RUNTIME_INSPECT_PORT)
  // 先读密钥：钥匙串锁定时直接把原因抛给 acp:connect，不留下已激活却无人使用的浏览器运行时
  const dataKey = getDataKey(account.id), gatewayKey = getGatewayKey(account.id)
  // 浏览器服务按账号激活；runtime 就绪后由能力连接按它的描述符注册浏览器能力
  await activateBrowserRuntime(account.id)
  if (currentAccount()?.id !== account.id || currentAccount()?.server.url !== account.server.url) { closeBrowserRuntime(); return }
  // 版本与平台随反馈等上报进服务端；未打包的开发版统一记 dev，与设备上报的约定一致
  const init = { type: 'init', serverUrl: account.server.url, userId: account.user.id, deviceName: hostname(), dataKey, gatewayKey, clientVersion: app.isPackaged ? app.getVersion() : 'dev', platform: 'desktop', webOrigin }
  const args = ['--profile-dir', profile, ...(bin ? ['--engine-bin', bin] : [])]
  const proc = utilityProcess.fork(runtimeEntry, args, {
    serviceName: 'monkeyai-runtime',
    ...(execArgv.length ? { execArgv } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MONKEYAI_PROFILE_DIR: profile, MONKEYAI_DESIGN_EXPERT_DIR: designExpertDir() },
  })
  child = proc
  if (execArgv.length) console.log('[main] runtime inspector enabled; connect through chrome://inspect')
  // 运行时与引擎的输出按行进日志文件并回显到控制台；init 消息里的密钥不走这条路
  const stdout = runtimeOutputLogger('stdout')
  const stderr = runtimeOutputLogger('stderr')
  proc.stdout?.on('data', (d: Buffer) => stdout.write(d))
  proc.stderr?.on('data', (d: Buffer) => stderr.write(d))
  proc.on('message', (message: { type?: string; id?: number; key?: GatewayKey | null; sessionId?: string; http?: unknown }) => {
    if (child === proc && message?.type === 'session/deleted' && typeof message.sessionId === 'string') onSessionDeleted(account.id, message.sessionId)
    // 同一账号改地址时旧进程可能仍在退出，不能把新登录态交给旧连接。
    if (child !== proc) {
      if (message?.type === 'token/request') proc.postMessage({ type: 'token', id: message.id, accessToken: null })
      if (message?.type === 'gateway/save') proc.postMessage({ type: 'gateway/saved', id: message.id, error: 'Runtime is no longer active' })
      return
    }
    if (message?.type === 'ready') {
      status = 'ready'
      endpoint = runtimeEndpoint(message.http)
      // 启动成功：连续失败计数清零，之后的崩溃从第一级退避重新开始
      restart = recordReady()
      // 端口可以进日志，token 不行
      console.log(`[main] runtime ready${endpoint ? ` at ${endpoint.httpBase}` : ' without its local HTTP surface; pages use MessagePort'}`)
      if (endpoint) capabilities?.connect(endpoint)
      settleReadyWaiters()
    } else if (message?.type === 'gateway/save') {
      try {
        saveGatewayKey(account.id, message.key ?? null)
        proc.postMessage({ type: 'gateway/saved', id: message.id })
      } catch {
        proc.postMessage({ type: 'gateway/saved', id: message.id, error: 'Could not save gateway credential' })
      }
    } else if (message?.type === 'token/request') {
      // 运行时要 access token 去拉团队配置；刷新逻辑在主进程
      void ensureAccessToken(account.id)
        .catch(() => null)
        .then((accessToken) => proc.postMessage({ type: 'token', id: message.id, accessToken: child === proc ? accessToken : null }))
    }
  })
  // 启动参数经消息给，不走环境变量：数据密钥不能泄漏给引擎和它拉起的子进程
  proc.postMessage(init)
  proc.on('exit', (code) => {
    stdout.flush()
    stderr.flush()
    console.log(`[main] runtime exited with code ${code}`)
    if (child !== proc) return
    capabilities?.disconnect()
    closeBrowserRuntime()
    child = null
    status = 'exited'
    endpoint = null
    restart = recordUnexpectedExit(restart, Date.now())
    // 等 ready 的连接请求立刻失败，不必等到超时；页面会按自己的节奏重连
    settleReadyWaiters(new Error(ErrorCode.runtimeExited))
    if (isCircuitOpen(restart, Date.now())) console.error(`[main] runtime exited ${restart.failures} times in a row; pausing restarts`)
    // 意外退出：MessagePort 对端没了页面察觉不到，主动告诉它通道已死，页面会重连并触发重启
    for (const win of liveWindows()) win.webContents.send('acp:closed')
  })
}

/** UtilityProcess.kill() 只发 SIGTERM；优雅期过后直接强杀（Windows 上 process.kill 即强制结束） */
function forceKill(proc: UtilityProcess): void {
  try {
    if (proc.pid) process.kill(proc.pid, 'SIGKILL')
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
  capabilities?.disconnect()
  closeBrowserRuntime()
  cancelBackoff()
  const proc = child
  child = null
  status = 'stopped'
  endpoint = null
  activeProfile = null
  activeServerUrl = null
  settleReadyWaiters(new Error(ErrorCode.runtimeStopped))
  if (!proc) return Promise.resolve()
  return new Promise((resolve) => {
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
    // 运行时收到 SIGTERM 会先让引擎优雅退出
    proc.kill()
  })
}

/** 让运行时跟随当前账号：有账号就按它的 profile 跑，没有就停；意外退出后按退避拉起，熔断中不拉起 */
export function syncRuntimeToAccount(): Promise<void> {
  transition = transition.catch(() => {}).then(async () => {
    const account = currentAccount()
    const wanted = account ? profileDir(account.id) : null
    if (wanted === activeProfile && account?.server.url === activeServerUrl && child) return
    await stop()
    if (!currentAccount()) return
    const delay = restartDelayMs(restart, Date.now())
    if (delay === null) return
    if (delay > 0) {
      console.log(`[main] runtime restart in ${delay}ms after ${restart.failures} consecutive exit(s)`)
      if (!(await waitBackoff(delay))) return
    }
    const latest = currentAccount()
    if (latest) await start(latest)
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

/** 退出登录前让运行时撤销这台设备的调用密钥；最多等 5 秒，失败不阻塞退出 */
function revokeDeviceKey(): Promise<void> {
  const proc = child
  if (!proc || status !== 'ready') return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, 5_000)
    function done() {
      clearTimeout(timer)
      proc?.off('message', onMessage)
      resolve()
    }
    function onMessage(message: { type?: string }) {
      if (message?.type === 'logout/done') done()
    }
    proc.on('message', onMessage)
    proc.postMessage({ type: 'logout' })
  })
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

/** 页面要连运行时：按需拉起并等它就绪；拿不到时抛出页面认得的错误码 */
async function readyRuntime(sender: WebContents): Promise<UtilityProcess> {
  await syncRuntimeToAccount()
  // 熔断中不拉起；页面按这个错误文本提示用户，稍后再试
  if (!child) throw new Error(runtimeFailed() ? ErrorCode.runtimeFailed : ErrorCode.noActiveAccount)
  await whenReady()
  const proc = child
  if (!proc || status !== 'ready' || sender.isDestroyed()) throw new Error(ErrorCode.runtimeUnavailable)
  return proc
}

export function setupRuntime(options: { webOrigin: string }): void {
  webOrigin = options.webOrigin
  const host = capabilities = new CapabilityHost({
    providers: [browserCapability(browserService, app.getVersion())],
    // 会话删除仍经 HostLink 的 session/deleted 送达（MessagePort 退路还在时两条路都可能断）
    onSessionDeleted: () => {},
    log: line => console.warn(line),
  })
  setBrowserCapabilityListener(() => host.refresh('browser'))
  setAccountChangeListener(() => void syncRuntimeToAccount())
  setBeforeAccountUpdate(accountId => {
    transition = transition.catch(() => {}).then(async () => {
      if (activeProfile === profileDir(accountId)) await stop()
    })
    return transition
  })
  setLogoutHook(revokeDeviceKey)
  // 页面要运行时的本机 HTTP 面：token 只交给我们自己窗口的主 frame（handle 已校验来源）
  handle('runtime:endpoint', none, async (event) => {
    await readyRuntime(event.sender)
    return endpoint
  })
  // 页面请求 ACP 通道：一对端口，port1 → 运行时，port2 → 页面（经 preload 转 window.postMessage）
  handle('acp:connect', (args): [string] => [text(args[0], ErrorCode.invalidRequest, 128)], async (event, requestId) => {
    const proc = await readyRuntime(event.sender)
    const { port1, port2 } = new MessageChannelMain()
    proc.postMessage({ type: 'acp' }, [port1])
    event.sender.postMessage('acp:port', requestId, [port2])
  })
  app.on('before-quit', () => {
    void stop()
  })
}
