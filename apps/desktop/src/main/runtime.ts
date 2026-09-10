import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import runtimeEntry from '@monkeyai/runtime?modulePath'
import { currentAccount, ensureAccessToken, getDataKey, getGatewayKey, saveGatewayKey, profileDir, setAccountChangeListener, setBeforeAccountUpdate, setLogoutHook } from './accounts'
import { resourcesDir } from './paths'
import { runtimeDebugArguments } from './runtime-debug'
import type { Account } from '@monkeyai/host-bridge'
import type { GatewayKey } from '@monkeyai/protocol'

let onSessionDeleted: (accountId: string, sessionId: string) => void = () => {}
export function setSessionDeletedListener(listener: typeof onSessionDeleted): void { onSessionDeleted = listener }

// 运行时监督：按当前账号的 profile 目录拉起 packages/runtime（utilityProcess），
// 账号切换时重启；页面要通道时建一对 MessagePort，一头给运行时、一头给页面。
// 引擎二进制：打包后在 Resources/bin/ohmyagent，开发时由运行时按 PATH 查找（或 MONKEYAI_OHMYAGENT_BIN）。

export type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'exited'

let child: UtilityProcess | null = null
let status: RuntimeStatus = 'stopped'
let activeProfile: string | null = null
let activeServerUrl: string | null = null
let transition: Promise<void> = Promise.resolve()
const readyWaiters: (() => void)[] = []

export function runtimeStatus(): RuntimeStatus {
  return status
}

function engineBin(): string | undefined {
  if (process.env.MONKEYAI_OHMYAGENT_BIN) return process.env.MONKEYAI_OHMYAGENT_BIN
  const name = process.platform === 'win32' ? 'ohmyagent.exe' : 'ohmyagent'
  // 打包后在 Resources/bin；开发时用 scripts/engine.mjs 编到 resources/bin/<os>-<arch> 的那份，都没有才回退 PATH
  const osName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform
  const candidate = app.isPackaged ? join(process.resourcesPath, 'bin', name) : join(resourcesDir, 'bin', `${osName}-${process.arch}`, name)
  return existsSync(candidate) ? candidate : undefined
}

function start(account: Account): void {
  const profile = profileDir(account.id)
  status = 'starting'
  activeProfile = profile
  activeServerUrl = account.server.url
  const bin = engineBin()
  const execArgv = runtimeDebugArguments(app.isPackaged, process.env.MONKEYAI_RUNTIME_INSPECT_PORT)
  const init = { type: 'init', serverUrl: account.server.url, userId: account.user.id, deviceName: hostname(), dataKey: getDataKey(account.id), gatewayKey: getGatewayKey(account.id) }
  const args = ['--profile-dir', profile, ...(bin ? ['--engine-bin', bin] : [])]
  const proc = utilityProcess.fork(runtimeEntry, args, {
    serviceName: 'monkeyai-runtime',
    ...(execArgv.length ? { execArgv } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MONKEYAI_PROFILE_DIR: profile },
  })
  child = proc
  if (execArgv.length) console.log('[main] runtime inspector enabled; connect through chrome://inspect')
  proc.stdout?.on('data', (d: Buffer) => console.log(`[runtime] ${String(d).trimEnd()}`))
  proc.stderr?.on('data', (d: Buffer) => console.log(String(d).trimEnd()))
  proc.on('message', (message: { type?: string; id?: number; key?: GatewayKey | null; sessionId?: string }) => {
    if (child === proc && message?.type === 'session/deleted' && typeof message.sessionId === 'string') onSessionDeleted(account.id, message.sessionId)
    // 同一账号改地址时旧进程可能仍在退出，不能把新登录态交给旧连接。
    if (child !== proc) {
      if (message?.type === 'token/request') proc.postMessage({ type: 'token', id: message.id, accessToken: null })
      if (message?.type === 'gateway/save') proc.postMessage({ type: 'gateway/saved', id: message.id, error: 'Runtime is no longer active' })
      return
    }
    if (message?.type === 'ready') {
      status = 'ready'
      console.log('[main] runtime ready')
      for (const w of readyWaiters.splice(0)) w()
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
    console.log(`[main] runtime exited with code ${code}`)
    if (child === proc) {
      child = null
      status = 'exited'
      // 意外退出：MessagePort 对端没了页面察觉不到，主动告诉它通道已死，页面会重连并触发重启
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('acp:closed')
    }
  })
}

function stop(): Promise<void> {
  const proc = child
  child = null
  status = 'stopped'
  activeProfile = null
  activeServerUrl = null
  if (!proc) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill()
      resolve()
    }, 10_000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    // 运行时收到 SIGTERM 会先让引擎优雅退出
    proc.kill()
  })
}

/** 让运行时跟随当前账号：有账号就按它的 profile 跑，没有就停 */
export function syncRuntimeToAccount(): Promise<void> {
  transition = transition.catch(() => {}).then(async () => {
    const account = currentAccount()
    const wanted = account ? profileDir(account.id) : null
    if (wanted === activeProfile && account?.server.url === activeServerUrl && child) return
    await stop()
    const latest = currentAccount()
    if (latest) start(latest)
  })
  return transition
}

function whenReady(): Promise<void> {
  if (status === 'ready') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime not ready')), 20_000)
    readyWaiters.push(() => {
      clearTimeout(timer)
      resolve()
    })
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

export function setupRuntime(): void {
  setAccountChangeListener(() => void syncRuntimeToAccount())
  setBeforeAccountUpdate(accountId => {
    transition = transition.catch(() => {}).then(async () => {
      if (activeProfile === profileDir(accountId)) await stop()
    })
    return transition
  })
  setLogoutHook(revokeDeviceKey)
  // 页面请求 ACP 通道：一对端口，port1 → 运行时，port2 → 页面（经 preload 转 window.postMessage）
  ipcMain.handle('acp:connect', async (event, requestId: unknown) => {
    if (typeof requestId !== 'string' || !requestId || requestId.length > 128) throw new Error('invalid connection request')
    await syncRuntimeToAccount()
    if (!child) throw new Error('no active account')
    await whenReady()
    const proc = child
    if (!proc || status !== 'ready' || event.sender.isDestroyed()) throw new Error('runtime connection is no longer available')
    const { port1, port2 } = new MessageChannelMain()
    proc.postMessage({ type: 'acp' }, [port1])
    event.sender.postMessage('acp:port', requestId, [port2])
  })
  app.on('before-quit', () => {
    void stop()
  })
}
