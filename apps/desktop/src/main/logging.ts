/**
 * [INPUT]: 依赖 Electron 用户数据目录、文件系统和受校验的 IPC。
 * [OUTPUT]: 提供分来源日志写入、轮转、刷新与诊断入口。
 * [POS]: 桌面宿主共用的文件日志边界；收集主进程与子进程诊断，不接收凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'
import { app, shell } from 'electron'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import { handle, none } from './ipc'

// 主进程的文件日志：main、runtime、engine 三个来源写同一个 main.log，按大小轮转。
// 写入用同步 append：主进程日志量很小（运行时的几行输出加关键事件），同步写保证顺序、崩溃前已落盘，
// 也不用处理流的背压和退出前的 drain；代价是每行一次系统调用，这个量级可以忽略。
// 不记任何凭据：token、网关密钥、MCP headers 从不经过这里；运行时的 init 消息也不打印。

export type LogLevel = 'info' | 'warn' | 'error'
export type LogSource = 'main' | 'runtime' | 'engine' | 'design'

export const LOG_FILE = 'main.log'
export const MAX_LOG_BYTES = 5 * 1024 * 1024
export const LOG_HISTORY = 3

interface LogState {
  directory: string
  file: string
  size: number
  maxBytes: number
  history: number
  failed: boolean
}

let state: LogState | null = null
// 接管前的控制台方法：运行时输出经日志模块回显时用它们，避免被接管后的 console 再记一次
const original = { log: console.log, info: console.info, warn: console.warn, error: console.error }

/**
 * 日志放在应用数据目录下的 logs/，三个平台一致，也不进 ~/Library/Logs 这类系统日志收集范围：
 * 日志里有会话 id、路径等信息，不该跟着 Console.app 或诊断打包被顺手带走。
 * 指定了 MONKEYAI_USER_DATA 的实例（测试、多开）自然也各自一份。
 */
export function resolveLogsDirectory(userData: string): string {
  return join(userData, 'logs')
}

function defaultLogsDirectory(): string {
  // 不能用 app.setAppLogsPath() 的默认值：macOS 上它取 Info.plist 的 CFBundleName，开发模式下是 Electron
  const directory = resolveLogsDirectory(app.getPath('userData'))
  app.setAppLogsPath(directory)
  return directory
}

export function setupLogging(directory = defaultLogsDirectory(), options: { maxBytes?: number; history?: number } = {}): void {
  // 目录 700、文件 600：只有当前用户能读
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, LOG_FILE)
  for (const existing of [file, ...Array.from({ length: options.history ?? LOG_HISTORY }, (_, index) => `${file}.${index + 1}`)]) {
    try { if (existsSync(existing)) chmodSync(existing, 0o600) } catch { /* 权限收紧失败不影响写日志 */ }
  }
  let size = 0
  try { size = statSync(file).size } catch { /* 还没有日志文件 */ }
  state = { directory, file, size, maxBytes: options.maxBytes ?? MAX_LOG_BYTES, history: options.history ?? LOG_HISTORY, failed: false }
  captureConsole()
  // 只观察不接管：Electron 对主进程未捕获异常的默认处理（弹框）保持不变
  process.on('uncaughtExceptionMonitor', (error, origin) => writeLog('error', 'main', `${origin}: ${describe(error)}`))
  writeLog('info', 'main', `MonkeyAI ${app.getVersion()} starting on ${process.platform} ${process.arch}, electron ${process.versions.electron}, node ${process.versions.node}`)
}

export function logsDirectory(): string {
  if (!state) throw new Error('logging_not_ready')
  return state.directory
}

export function currentLogFile(): string {
  if (!state) throw new Error('logging_not_ready')
  return state.file
}

/** 当前日志文件的字节数；没有文件时为 0 */
export function currentLogSize(): number {
  return state?.size ?? 0
}

/** 写入是同步的，这里只补一条收尾记录；保留这个入口是为了将来换成异步写时调用点不用变 */
export function flushLogs(): void {
  if (state) writeLog('info', 'main', 'quitting')
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

export function writeLog(level: LogLevel, source: LogSource, message: string): void {
  if (!state) return
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${source.padEnd(7)} ${message}\n`
  const bytes = Buffer.byteLength(line)
  if (state.size > 0 && state.size + bytes > state.maxBytes) rotate()
  try {
    appendFileSync(state.file, line, { mode: 0o600 })
    state.size += bytes
    state.failed = false
  } catch (error) {
    // 磁盘满或目录被删：只报一次，不刷屏，也不能因为日志写不进去影响应用
    if (!state.failed) original.error(`[logging] cannot write ${state.file}: ${(error as Error).message}`)
    state.failed = true
  }
}

/** main.log → main.log.1 → … → main.log.<history>，最老的删掉 */
function rotate(): void {
  if (!state) return
  const { file, history } = state
  try {
    rmSync(`${file}.${history}`, { force: true })
    for (let index = history - 1; index >= 1; index--) {
      if (existsSync(`${file}.${index}`)) renameSync(`${file}.${index}`, `${file}.${index + 1}`)
    }
    if (existsSync(file)) renameSync(file, `${file}.1`)
  } catch (error) {
    original.error(`[logging] cannot rotate ${file}: ${(error as Error).message}`)
  }
  state.size = 0
}

/** console.* 同时写文件并原样输出到原控制台，开发时终端里照旧能看到 */
function captureConsole(): void {
  const wrap = (method: 'log' | 'info' | 'warn' | 'error', level: LogLevel) => {
    const base = original[method]
    console[method] = (...args: unknown[]) => {
      base.apply(console, args)
      writeLog(level, 'main', format(...args))
    }
  }
  wrap('log', 'info')
  wrap('info', 'info')
  wrap('warn', 'warn')
  wrap('error', 'error')
}

/** 运行时自己给每行加 [runtime] 前缀，引擎输出再套一层 [engine]；剥掉前缀后按来源归类。没有前缀的行（崩溃堆栈、Node 自己的警告）归给这个子进程 */
function classify(line: string, fallback: LogSource): { source: LogSource; message: string } {
  if (line.startsWith('[design] ')) return { source: 'design', message: line.slice('[design] '.length) }
  const message = line.startsWith('[runtime] ') ? line.slice('[runtime] '.length) : line
  if (message.startsWith('[engine] ')) return { source: 'engine', message: message.slice('[engine] '.length) }
  return { source: line.startsWith('[runtime] ') ? 'runtime' : fallback, message }
}

/**
 * 运行时子进程 stdout / stderr 的接收器：按行切分，跨 chunk 的半行留到下一次；每行写文件并回显到控制台。
 * 运行时的正常日志走 stderr，所以两个流都按 info 记，级别只由内容决定不了。
 */
export function runtimeOutputLogger(stream: 'stdout' | 'stderr', fallback: LogSource = 'runtime'): { write(chunk: Buffer | string): void; flush(): void } {
  let tail = ''
  const emit = (raw: string) => {
    const line = raw.trimEnd()
    if (!line) return
    const { source, message } = classify(line, fallback)
    original.log(`[${source}] ${message}`)
    writeLog(stream === 'stderr' && source === 'main' ? 'warn' : 'info', source, message)
  }
  return {
    write(chunk) {
      const text = tail + String(chunk)
      const lines = text.split(/\r?\n/)
      tail = lines.pop() ?? ''
      for (const line of lines) emit(line)
    },
    flush() {
      const rest = tail
      tail = ''
      if (rest) emit(rest)
    },
  }
}

export interface DiagnosticsSnapshot {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  runtime: string
  packaged: boolean
  userDataDir: string
  arch: string
  logsDirectory: string
  logFile: string
  logFileSize: number
}

/** 设置页诊断分区用的两个通道：读取诊断信息、在系统文件管理器里打开日志目录 */
export function setupDiagnosticsIpc(runtimeStatus: () => string): void {
  handle('diagnostics:get', none, (): DiagnosticsSnapshot => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    runtime: runtimeStatus(),
    packaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    arch: process.arch,
    logsDirectory: logsDirectory(),
    logFile: currentLogFile(),
    logFileSize: currentLogSize(),
  }))
  handle('diagnostics:openLogs', none, async () => {
    // openPath 失败时返回错误文本而不是抛错
    const failure = await shell.openPath(logsDirectory())
    if (failure) throw new CodedError(ErrorCode.logsOpenFailed, failure)
  })
}
