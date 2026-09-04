import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain, MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import runtimeEntry from '@monkeyai/runtime?modulePath'
import { currentAccount, profileDir, setAccountChangeListener } from './accounts'

// 运行时监督：按当前账号的 profile 目录拉起 packages/runtime（utilityProcess），
// 账号切换时重启；页面要通道时建一对 MessagePort，一头给运行时、一头给页面。
// 引擎二进制：打包后在 Resources/bin/ohmyagent，开发时由运行时按 PATH 查找（或 MONKEYAI_OHMYAGENT_BIN）。

export type RuntimeStatus = 'stopped' | 'starting' | 'ready' | 'exited'

let child: UtilityProcess | null = null
let status: RuntimeStatus = 'stopped'
let activeProfile: string | null = null
const readyWaiters: (() => void)[] = []

export function runtimeStatus(): RuntimeStatus {
  return status
}

function engineBin(): string | undefined {
  if (process.env.MONKEYAI_OHMYAGENT_BIN) return process.env.MONKEYAI_OHMYAGENT_BIN
  const bundled = join(process.resourcesPath, 'bin', process.platform === 'win32' ? 'ohmyagent.exe' : 'ohmyagent')
  return app.isPackaged && existsSync(bundled) ? bundled : undefined
}

function start(profile: string): void {
  status = 'starting'
  activeProfile = profile
  const bin = engineBin()
  const args = ['--profile-dir', profile, ...(bin ? ['--engine-bin', bin] : [])]
  const proc = utilityProcess.fork(runtimeEntry, args, {
    serviceName: 'monkeyai-runtime',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MONKEYAI_PROFILE_DIR: profile },
  })
  child = proc
  proc.stdout?.on('data', (d: Buffer) => console.log(`[runtime] ${String(d).trimEnd()}`))
  proc.stderr?.on('data', (d: Buffer) => console.log(String(d).trimEnd()))
  proc.on('message', (message: { type?: string }) => {
    if (message?.type === 'ready') {
      status = 'ready'
      console.log('[main] runtime ready')
      for (const w of readyWaiters.splice(0)) w()
    }
  })
  proc.on('exit', (code) => {
    console.log(`[main] runtime exited with code ${code}`)
    if (child === proc) {
      child = null
      status = 'exited'
    }
  })
}

function stop(): Promise<void> {
  const proc = child
  child = null
  status = 'stopped'
  activeProfile = null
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
export async function syncRuntimeToAccount(): Promise<void> {
  const account = currentAccount()
  const wanted = account ? profileDir(account.id) : null
  if (wanted === activeProfile && child) return
  await stop()
  if (wanted) start(wanted)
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

export function setupRuntime(): void {
  setAccountChangeListener(() => void syncRuntimeToAccount())
  // 页面请求 ACP 通道：一对端口，port1 → 运行时，port2 → 页面（经 preload 转 window.postMessage）
  ipcMain.handle('acp:connect', async (event) => {
    if (!child) await syncRuntimeToAccount()
    if (!child) throw new Error('no active account')
    await whenReady()
    const { port1, port2 } = new MessageChannelMain()
    child.postMessage({ type: 'acp' }, [port1])
    event.sender.postMessage('acp:port', null, [port2])
  })
  app.on('before-quit', () => {
    void stop()
  })
}
