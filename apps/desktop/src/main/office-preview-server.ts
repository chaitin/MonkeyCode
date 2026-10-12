/**
 * [INPUT]: 依赖预览二进制定位、Electron 生命周期与共享重启策略。
 * [OUTPUT]: 提供 Office 预览服务的按需启动、端点发现与停止函数。
 * [POS]: 桌面本机预览服务监督者；经 ready 握手取得端口，失败时退避并回收进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { officePreviewBin } from './runtime-bin'
import { resourcesDir } from './paths'
import { initialRestartState, isCircuitOpen, recordReady, recordUnexpectedExit, restartDelayMs, RESTART_COOLDOWN_MS, type RestartState } from './restart-policy'
import { ErrorCode } from '@monkeyai/protocol'

// office 预览服务（mso-preview-server 的 office-preview-server bin）随应用按需拉起并监督：
// main 生成随机 token 作为唯一参数交过去，服务绑 127.0.0.1:0 并在 stdout 报一行 {"event":"ready","port"}，
// 之后页面经 baseUrl/p/<id>?t=<token> 与它通信。崩溃后按和 runtime 一样的指数退避重启，连续失败熔断，
// 退出时杀掉。二进制定位见 runtime-bin.ts。
//
// 开发版（!app.isPackaged）固定端口与 token，方便直接用浏览器打开预览页调试；
// 打包版每次随机，token 不进日志、不落盘。可用 MONKEYAI_OFFICE_PREVIEW_PORT / MONKEYAI_OFFICE_PREVIEW_TOKEN 覆盖。

export interface OfficePreviewEndpoint {
  baseUrl: string
  token: string
}

/** 强杀后等待退出事件的上限（退出处理里只粗略等待，不阻塞退出） */
const READY_TIMEOUT_MS = 15_000
/** 开发版固定端口；避开独立 mso-preview-server 的默认 18080 */
const DEV_PORT = 18091
const DEV_TOKEN = 'monkeyai-office-preview-dev'

let child: ChildProcess | null = null
let endpoint: OfficePreviewEndpoint | null = null
let restart: RestartState = initialRestartState()
let timer: ReturnType<typeof setTimeout> | null = null
let stopping = false
const readyWaiters: { resolve: (endpoint: OfficePreviewEndpoint) => void; reject: (error: Error) => void }[] = []

/** 已就绪的预览服务地址；没有时为 null */
export function officePreviewEndpoint(): OfficePreviewEndpoint | null {
  return endpoint
}

function settleReadyWaiters(error: Error): void {
  for (const waiter of readyWaiters.splice(0)) waiter.reject(error)
}

/** 等预览服务就绪；没在跑就按需拉起。拿不到时以 office_preview_unavailable 失败，前端显示重试 */
export function ensureOfficePreview(): Promise<OfficePreviewEndpoint> {
  if (endpoint) return Promise.resolve(endpoint)
  if (isCircuitOpen(restart, Date.now())) return Promise.reject(new Error(ErrorCode.officePreviewUnavailable))
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: (value: OfficePreviewEndpoint) => { clearTimeout(deadline); resolve(value) },
      reject: (error: Error) => { clearTimeout(deadline); reject(error) },
    }
    const deadline = setTimeout(() => {
      const index = readyWaiters.indexOf(waiter)
      if (index >= 0) readyWaiters.splice(index, 1)
      reject(new Error(ErrorCode.officePreviewUnavailable))
    }, READY_TIMEOUT_MS)
    readyWaiters.push(waiter)
    start()
  })
}

/** 子进程环境：不抓远程字体；随包分发的替换映射和字体目录存在时指给它们，开发时缺文件就退回内置默认 */
function previewEnv(bin: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_REMOTE_FONTS: '1' }
  const substitution = join(dirname(bin), 'font_subtitution.yaml')
  if (existsSync(substitution)) env.FONT_SUBSTITUTION_FILE = substitution
  // 随包字体目录是可选资源（仓库不带字体）；存在才告诉服务，作为最后的 fallback。
  const fonts = join(resourcesDir, 'fonts')
  if (existsSync(fonts)) env.FONT_BUNDLED_DIR = fonts
  return env
}

/** 开发版的固定端口；环境变量可覆盖，非法值退回默认 */
function devPort(): string {
  const value = Number(process.env.MONKEYAI_OFFICE_PREVIEW_PORT)
  return Number.isInteger(value) && value > 0 && value <= 65535 ? String(value) : String(DEV_PORT)
}

/** ready 行里的端口；格式不对按没有处理 */
function endpointFor(port: unknown, token: string): OfficePreviewEndpoint | null {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
  return { baseUrl: `http://127.0.0.1:${port}`, token }
}

function start(): void {
  if (child || stopping || timer) return
  const dev = !app.isPackaged
  const token = dev ? process.env.MONKEYAI_OFFICE_PREVIEW_TOKEN || DEV_TOKEN : randomBytes(24).toString('hex')
  let bin: string
  try {
    bin = officePreviewBin()
  } catch (error) {
    settleReadyWaiters(error instanceof Error ? error : new Error(ErrorCode.officePreviewUnavailable))
    return
  }
  const env = previewEnv(bin)
  // 服务默认绑 0（系统分配端口）；开发版固定端口，页面地址稳定，便于直接在浏览器打开
  if (dev) env.PREVIEW_PORT = devPort()
  const proc = spawn(bin, [token], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env })
  child = proc
  proc.stderr?.on('data', (data: Buffer) => console.warn('[office-preview] ' + String(data).trim()))
  let pending = ''
  proc.stdout?.on('data', (chunk: Buffer) => {
    pending += String(chunk)
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline).trim()
      pending = pending.slice(newline + 1)
      if (!line.startsWith('{')) continue
      let event: { event?: unknown; port?: unknown } | null = null
      try { event = JSON.parse(line) } catch { event = null }
      if (event?.event !== 'ready' || child !== proc) continue
      const ready = endpointFor(event.port, token)
      if (!ready) { forceKill(proc); continue }
      endpoint = ready
      restart = recordReady()
      for (const waiter of readyWaiters.splice(0)) waiter.resolve(ready)
    }
  })
  let gone = false
  const onExit = (code: number | null) => {
    if (gone) return
    gone = true
    if (child !== proc) return
    child = null
    endpoint = null
    settleReadyWaiters(new Error(ErrorCode.officePreviewUnavailable))
    if (stopping) return
    restart = recordUnexpectedExit(restart, Date.now())
    const delay = restartDelayMs(restart, Date.now())
    if (delay === null) {
      console.error(`[office-preview] exited ${restart.failures} times in a row (last code ${code}); previews are unavailable, retrying in ${RESTART_COOLDOWN_MS}ms`)
      timer = setTimeout(() => { timer = null; start() }, RESTART_COOLDOWN_MS)
      return
    }
    if (delay > 0) console.warn(`[office-preview] exited with code ${code}; restarting in ${delay}ms`)
    timer = setTimeout(() => { timer = null; start() }, delay)
  }
  proc.on('error', error => {
    console.error(`[office-preview] could not be started: ${error.message}`)
    onExit(null)
  })
  proc.on('exit', code => onExit(code))
}

function forceKill(proc: ChildProcess): void {
  try { proc.kill('SIGKILL') } catch { /* already gone */ }
}

/** 应用退出时停止监督的进程；之后不再拉起 */
export function stopOfficePreview(): void {
  stopping = true
  if (timer) clearTimeout(timer)
  timer = null
  settleReadyWaiters(new Error(ErrorCode.officePreviewUnavailable))
  const proc = child
  child = null
  endpoint = null
  try { proc?.kill() } catch { /* already gone */ }
}

app.on('before-quit', stopOfficePreview)
