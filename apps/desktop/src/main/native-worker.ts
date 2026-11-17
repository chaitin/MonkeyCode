/**
 * [INPUT]: 依赖 Electron utilityProcess、随包 Node、独立引导入口与共享 JSON 消息编码。
 * [OUTPUT]: 提供 forkNativeWorker 与 NativeWorker，统一消息、退出及输出流契约。
 * [POS]: 原生图片进程的启动边界；Linux 避开 Electron 的系统 GLib 符号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, utilityProcess } from 'electron'
import { fork } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { join, relative, isAbsolute, sep } from 'node:path'
import bootstrap from '../native-worker.ts?modulePath'
import { decodeNativeMessage, encodeNativeMessage } from '../native-worker-ipc'

export interface NativeWorker {
  readonly pid?: number
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  once(event: 'exit', listener: (code: number) => void): unknown
  kill(): unknown
}

function nativeWorkerEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // ---- Node 不继承 Electron 启动参数或外部原生库注入 ----
  const excluded = new Set(['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH'])
  return Object.fromEntries(Object.entries(source).filter(([key]) => !excluded.has(key.toUpperCase())))
}

function unpackedEntry(entry: string): string {
  if (!app.isPackaged) return entry
  const path = relative(app.getAppPath(), entry)
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) throw new Error('native_worker_entry_invalid')
  return join(app.getAppPath() + '.unpacked', path)
}

export function forkNativeWorker(entry: string, serviceName: string, log: (line: string) => void): NativeWorker {
  if (process.platform !== 'linux') return utilityProcess.fork(entry, [], { serviceName, stdio: ['ignore', 'pipe', 'pipe'] })

  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  const execPath = join(resources, 'bin', ...(app.isPackaged ? [] : [`linux-${process.arch}`]), 'monkeyai-node')
  const child = fork(unpackedEntry(bootstrap), [unpackedEntry(entry)], {
    execPath, execArgv: [], serialization: 'json', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: nativeWorkerEnvironment(process.env),
  })
  const events = new EventEmitter()
  let exited = false
  const exit = (code: number) => {
    if (exited) return
    exited = true
    events.emit('exit', code)
  }
  child.on('message', message => {
    let decoded: unknown
    try { decoded = decodeNativeMessage(message) }
    catch { child.emit('error', new Error('native_worker_message_invalid')); return }
    events.emit('message', decoded)
  })
  child.on('error', error => {
    log(`${serviceName} node worker failed: ${error.message}`)
    // spawn 失败没有 exit 事件；其余错误先杀掉实际进程，再由 exit 回收。
    if (child.pid) child.kill('SIGKILL')
    else exit(-1)
  })
  child.on('exit', (code, signal) => {
    if (code !== 0) log(`${serviceName} node worker exited code=${code} signal=${signal ?? 'none'}`)
    exit(code ?? -1)
  })
  return {
    get pid() { return exited ? undefined : child.pid },
    stdout: child.stdout, stderr: child.stderr,
    on: events.on.bind(events), once: events.once.bind(events),
    postMessage(message) {
      if (exited) throw new Error('native_worker_disconnected')
      child.send(encodeNativeMessage(message) as Parameters<typeof child.send>[0], error => { if (error) child.emit('error', error) })
    },
    kill: () => child.kill(),
  }
}
