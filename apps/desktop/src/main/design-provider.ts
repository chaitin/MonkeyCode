import { app, utilityProcess, type UtilityProcess } from 'electron'
import designProviderEntry from '@monkeyai/design-provider?modulePath'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { runtimeOutputLogger } from './logging'

// 设计能力进程（apps/design-provider，docs/RUNTIME-ARCHITECTURE.md 第 6 节）：随应用启动，自己连 runtime 注册设计能力。
// main 只负责拉起它、把 runtime 的本机 HTTP 面交给它（每次 runtime 就绪都给新的），崩了按退避重启。
// 它崩了只影响设计画布与媒体工具，对话照常；runtime 会把它的工具从会话里拿掉，回来时再装上。
// 地址和 token 经 postMessage 交过去，不走环境变量，不进日志。

const RESTART_MIN_MS = 1_000
const RESTART_MAX_MS = 30_000
const STOP_GRACE_MS = 3_000

let child: UtilityProcess | null = null
let options: { version: string; expertDir: string } | null = null
let endpoint: RuntimeEndpoint | null = null
let failures = 0
let timer: ReturnType<typeof setTimeout> | null = null
let stopping = false

function start(): void {
  if (!options || child || stopping) return
  const proc = utilityProcess.fork(designProviderEntry, [], { serviceName: 'monkeyai-design', stdio: ['ignore', 'pipe', 'pipe'] })
  child = proc
  const stdout = runtimeOutputLogger('stdout')
  const stderr = runtimeOutputLogger('stderr')
  proc.stdout?.on('data', (data: Buffer) => stdout.write(data))
  proc.stderr?.on('data', (data: Buffer) => stderr.write(data))
  proc.postMessage({ type: 'init', version: options.version, expertDir: options.expertDir })
  proc.postMessage({ type: 'runtime', endpoint })
  // 起来一阵没崩就算稳定，之后的崩溃从第一级退避重新算
  const settled = setTimeout(() => { failures = 0 }, RESTART_MAX_MS)
  proc.on('exit', code => {
    clearTimeout(settled)
    stdout.flush()
    stderr.flush()
    if (child !== proc) return
    child = null
    if (stopping) return
    const delay = Math.min(RESTART_MIN_MS * 2 ** failures++, RESTART_MAX_MS)
    console.warn(`[main] design provider exited with code ${code}; restarting in ${delay}ms`)
    timer = setTimeout(() => { timer = null; start() }, delay)
  })
}

/** 应用启动时调用一次 */
export function setupDesignProvider(next: { version: string; expertDir: string }): void {
  options = next
  start()
  app.on('before-quit', () => void stopDesignProvider())
}

/** runtime 就绪（给出地址）或停了（null）：转告设计能力进程 */
export function setDesignRuntime(next: RuntimeEndpoint | null): void {
  endpoint = next
  child?.postMessage({ type: 'runtime', endpoint })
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
