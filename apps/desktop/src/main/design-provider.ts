/**
 * [INPUT]: 依赖 Electron utilityProcess、入口注入的设计能力路径、内置 CA 读取及共享重启策略。
 * [OUTPUT]: 向每个设计子进程交付同一份 SharpPreflight，不转发桌面 worker 健康状态； 提供设计能力进程启动、运行时端点与服务端 CA 范围交付、退出回收。
 * [POS]: main 的设计能力监督者；Go runtime 通过协议接入独立进程的能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, utilityProcess, type UtilityProcess } from 'electron'
import type { RuntimeEndpoint, SharpPreflight } from '@monkeyai/protocol'
import { readBuiltinCertificates } from './server-certificates'
import { runtimeOutputLogger } from './logging'
import { initialRestartState, recordReady, recordUnexpectedExit, restartDelayMs, RESTART_COOLDOWN_MS, RESTART_BACKOFF_MAX_MS, type RestartState } from './restart-policy'

// 设计能力进程（apps/design-provider，docs/RUNTIME-ARCHITECTURE.md 第 6 节）：随应用启动，自己连 runtime 注册设计能力。
// main 只负责拉起它、把 runtime 的本机 HTTP 面交给它（每次 runtime 就绪都给新的），崩了按和 runtime 一样的退避重启，
// 连续起不来就熔断，冷却后再试。它不在线时普通对话不受影响；设计会话还能对话（专家包 runtime 记着），只是没有画布与媒体工具，
// 新的设计会话建不了，它回来后工具再装上。地址和 token 经 postMessage 交过去，不走环境变量，不进日志。

const STOP_GRACE_MS = 3_000

let child: UtilityProcess | null = null
type DesignOptions = { entry: string; version: string; expertDir: string; imagePreflight?: Promise<SharpPreflight> }
let options: DesignOptions | null = null
let endpoint: RuntimeEndpoint | null = null
let serverUrl: string | undefined
let restart: RestartState = initialRestartState()
let timer: ReturnType<typeof setTimeout> | null = null
let stopping = false

function start(): void {
  if (!options || child || stopping) return
  const proc = utilityProcess.fork(options.entry, [], { serviceName: 'monkeyai-design', stdio: ['ignore', 'pipe', 'pipe'] })
  child = proc
  const stdout = runtimeOutputLogger('stdout', 'design')
  const stderr = runtimeOutputLogger('stderr', 'design')
  proc.stdout?.on('data', (data: Buffer) => stdout.write(data))
  proc.stderr?.on('data', (data: Buffer) => stderr.write(data))
  // 只有未打包的开发构建允许 respub 直连调试；打包后即使环境变量存在也不启用。
  const configuration = { type: 'init', version: options.version, expertDir: options.expertDir, debug: !app.isPackaged }
  void readBuiltinCertificates().then(ca => {
    if (child === proc) proc.postMessage({ ...configuration, ca })
  }).catch(() => { stderr.write('bundled CA is unavailable\n'); proc.kill() })
  proc.postMessage({ type: 'runtime', endpoint, serverUrl })
  void (options.imagePreflight ?? Promise.resolve<SharpPreflight>({ state: 'failed', reason: 'probe_failed' })).then(result => {
    if (child === proc && !stopping) proc.postMessage({ type: 'image-preflight', result })
  }).catch(() => {
    if (child === proc && !stopping) proc.postMessage({ type: 'image-preflight', result: { state: 'failed', reason: 'probe_failed' } })
  })
  // 起来一阵没崩就算稳定，之后的崩溃从第一级退避重新算
  const settled = setTimeout(() => { restart = recordReady() }, RESTART_BACKOFF_MAX_MS)
  proc.on('exit', code => {
    clearTimeout(settled)
    stdout.flush()
    stderr.flush()
    if (child !== proc) return
    child = null
    if (stopping) return
    restart = recordUnexpectedExit(restart, Date.now())
    const delay = restartDelayMs(restart, Date.now())
    if (delay === null) {
      // 启动即崩（原生模块加载失败之类）：不再每隔几十秒拉一次刷日志，冷却后再试一回
      console.error(`[main] design provider exited ${restart.failures} times in a row (last code ${code}); design is unavailable, retrying in ${RESTART_COOLDOWN_MS}ms`)
      timer = setTimeout(() => { timer = null; start() }, RESTART_COOLDOWN_MS)
      return
    }
    console.warn(`[main] design provider exited with code ${code}; restarting in ${delay}ms`)
    timer = setTimeout(() => { timer = null; start() }, delay)
  })
}

/** 应用启动时调用一次 */
export function setupDesignProvider(next: DesignOptions): void {
  options = next
  start()
  app.on('before-quit', () => void stopDesignProvider())
}

/** runtime 就绪（给出地址）或停了（null）：转告设计能力进程 */
export function setDesignRuntime(next: RuntimeEndpoint | null, server?: string): void {
  endpoint = next
  serverUrl = next ? server : undefined
  child?.postMessage({ type: 'runtime', endpoint, serverUrl })
}

export function stopDesignProvider(): Promise<void> {
  stopping = true
  if (timer) clearTimeout(timer)
  timer = null
  const proc = child
  child = null
  if (!proc) return Promise.resolve()
  return new Promise(resolve => {
    const kill = setTimeout(() => { try { if (proc.pid) process.kill(proc.pid, 'SIGKILL') } catch {} resolve() }, STOP_GRACE_MS)
    proc.once('exit', () => { clearTimeout(kill); resolve() })
    proc.kill()
  })
}
