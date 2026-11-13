/**
 * [INPUT]: 依赖 Electron 用户数据目录、文件系统、可失效的控制台输出与受校验的 IPC。
 * [OUTPUT]: 提供日志、轮转及白名单读取和 ACP 超时诊断；控制台管道断开不影响业务回调。
 * [POS]: 桌面宿主共用的日志边界；隔离同步与异步输出断管，不接管其他未捕获异常。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'
import { app, shell } from 'electron'
import { CodedError, DEVICE_UUID_PATTERN, ErrorCode } from '@monkeyai/protocol'
import type { AcpTimeoutDiagnostic, BrowserBounds, NativeViewportDiagnostic, SessionReadDiagnostic } from '@monkeyai/host-bridge'
import { flag, handle, integer, none, record, text, trustedWindow } from './ipc'

// 主进程、运行时、引擎和设计能力共用 main.log，按大小轮转。
// 写入用同步 append：主进程日志量很小（运行时的几行输出加关键事件），同步写保证顺序、崩溃前已落盘，
// 也不用处理流的背压和退出前的 drain；代价是每行一次系统调用，这个量级可以忽略。
// 不记任何凭据：token、网关密钥、MCP headers 从不经过这里；运行时的 init 消息也不打印。

export type LogLevel = 'info' | 'warn' | 'error'
export type LogSource = 'main' | 'runtime' | 'engine' | 'design' | 'image'

export const LOG_FILE = 'main.log'
export const MAX_LOG_BYTES = 5 * 1024 * 1024
export const LOG_HISTORY = 3
const DIAGNOSTIC_LABEL_LIMIT = 128
const DIAGNOSTIC_PATH_LIMIT = 1024
const DIAGNOSTIC_COORDINATE_LIMIT = 1_000_000
const DIAGNOSTIC_UUID = new RegExp(DEVICE_UUID_PATTERN)
const DIAGNOSTIC_SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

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
type ConsoleStream = 'stdout' | 'stderr'
const disconnectedConsoleStreams = new Set<ConsoleStream>()
let loggingHooksInstalled = false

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

/**
 * 目录与文件的权限。
 * 其他平台保持 700/600：只有当前用户能读，日志里的路径与会话 id 不跟着系统日志收集走。
 * 鸿蒙例外：应用私有目录本身只有本应用可达，但 hdc shell 也是在沙箱外唯一能拿到日志的身份，
 * 700/600 会让设备上的日志彻底不可读取（主进程 console 不进 hilog）。开发期的可观测性优先。
 */
const LOG_MODE = (process.platform as string) === 'ohos' ? { dir: 0o755, file: 0o644 } : { dir: 0o700, file: 0o600 }

export function setupLogging(directory = defaultLogsDirectory(), options: { maxBytes?: number; history?: number } = {}): void {
  mkdirSync(directory, { recursive: true, mode: LOG_MODE.dir })
  try { chmodSync(directory, LOG_MODE.dir) } catch { /* 已存在的目录可能改不了，不影响写日志 */ }
  const file = join(directory, LOG_FILE)
  for (const existing of [file, ...Array.from({ length: options.history ?? LOG_HISTORY }, (_, index) => `${file}.${index + 1}`)]) {
    try { if (existsSync(existing)) chmodSync(existing, LOG_MODE.file) } catch { /* 权限收紧失败不影响写日志 */ }
  }
  let size = 0
  try { size = statSync(file).size } catch { /* 还没有日志文件 */ }
  state = { directory, file, size, maxBytes: options.maxBytes ?? MAX_LOG_BYTES, history: options.history ?? LOG_HISTORY, failed: false }
  if (!loggingHooksInstalled) {
    // 外部启动器退出后，继承的管道可能同步抛错，也可能异步发出 error；两条路径都只停用失效的输出。
    for (const stream of ['stdout', 'stderr'] as const) process[stream].on('error', error => onConsoleError(stream, error))
    captureConsole()
    // 只观察不接管：Electron 对其他主进程未捕获异常的默认处理（弹框）保持不变。
    process.on('uncaughtExceptionMonitor', (error, origin) => writeLog('error', 'main', `${origin}: ${describe(error)}`))
    loggingHooksInstalled = true
  }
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
    appendFileSync(state.file, line, { mode: LOG_MODE.file })
    state.size += bytes
    state.failed = false
  } catch (error) {
    // 磁盘满或目录被删：只报一次，不刷屏，也不能因为日志写不进去影响应用
    if (!state.failed) echoConsole('error', [`[logging] cannot write ${state.file}: ${(error as Error).message}`])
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
    echoConsole('error', [`[logging] cannot rotate ${file}: ${(error as Error).message}`])
  }
  state.size = 0
}

/** 只处理控制台管道失效；不在这里再次写日志，避免磁盘与 stderr 同时失效时递归。 */
function onConsoleError(stream: ConsoleStream, error: unknown): void {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code !== 'EPIPE' && code !== 'ERR_STREAM_DESTROYED' && code !== 'ERR_STREAM_WRITE_AFTER_END') throw error
  disconnectedConsoleStreams.add(stream)
}

/** 控制台只是文件日志的附加回显；失效后不再向该流写入，另一条流仍可正常使用。 */
function echoConsole(method: keyof typeof original, args: unknown[]): void {
  const stream = method === 'warn' || method === 'error' ? 'stderr' : 'stdout'
  const output = process[stream]
  if (disconnectedConsoleStreams.has(stream) || output.destroyed || output.writableEnded) return
  try {
    original[method].apply(console, args)
  } catch (error) {
    onConsoleError(stream, error)
  }
}

/** console.* 先写文件，再原样回显；开发时终端里照旧能看到。 */
function captureConsole(): void {
  const wrap = (method: 'log' | 'info' | 'warn' | 'error', level: LogLevel) => {
    console[method] = (...args: unknown[]) => {
      writeLog(level, 'main', format(...args))
      echoConsole(method, args)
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
    writeLog(stream === 'stderr' && source === 'main' ? 'warn' : 'info', source, message)
    echoConsole('log', [`[${source}] ${message}`])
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
  /** 系统名称与版本，与设备登记上报的 platform / os_version 同源（见 os-info.ts） */
  osName: string
  osVersion: string
  /** 主机名；鸿蒙上是设备名 */
  hostname: string
  logsDirectory: string
  logFile: string
  logFileSize: number
}

function diagnosticChoice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) throw new Error(ErrorCode.invalidRequest)
  return value as T
}

function sessionReadDiagnostic(args: unknown[]): [SessionReadDiagnostic] {
  const value = record(args[0], ErrorCode.invalidRequest)
  const id = (v: unknown, pattern = DIAGNOSTIC_UUID): string => {
    if (typeof v !== 'string' || !pattern.test(v)) throw new Error(ErrorCode.invalidRequest)
    return v
  }
  // 重建固定字段，拒绝自由文本，避免错误堆栈、地址或票据进入日志。
  return [{
    requestId: id(value.requestId),
    ...(value.sessionId === undefined ? {} : { sessionId: id(value.sessionId, DIAGNOSTIC_SESSION_ID) }),
    ...(value.machineId === undefined ? {} : { machineId: id(value.machineId) }),
    ...(value.connectionId === undefined ? {} : { connectionId: id(value.connectionId) }),
    method: diagnosticChoice(value.method, ['_monkeyai/session/messages', '_monkeyai/session/tool_output', '_monkeyai/session/queue', '_monkeyai/session/state/get'] as const),
    event: diagnosticChoice(value.event, ['stage', 'slow', 'complete', 'failed'] as const),
    stage: diagnosticChoice(value.stage, ['endpoint', 'headers', 'body', 'parse', 'validate'] as const),
    elapsedMs: integer(value.elapsedMs, ErrorCode.invalidRequest, 0),
    stageMs: integer(value.stageMs, ErrorCode.invalidRequest, 0),
    bytes: integer(value.bytes, ErrorCode.invalidRequest, 0),
    ...(value.status === undefined ? {} : { status: integer(value.status, ErrorCode.invalidRequest, 100, 599) }),
    ...(value.reason === undefined ? {} : { reason: diagnosticChoice(value.reason, ['timeout', 'cancelled', 'target_changed', 'too_large', 'http_error', 'invalid_response', 'network_error', 'failed'] as const) }),
  }]
}

function acpTimeoutDiagnostic(args: unknown[]): [AcpTimeoutDiagnostic] {
  const value = record(args[0], ErrorCode.invalidRequest)
  const method = text(value.method, ErrorCode.invalidRequest, DIAGNOSTIC_LABEL_LIMIT)
  if (!/^[a-zA-Z_][a-zA-Z0-9_/]*$/.test(method)) throw new Error(ErrorCode.invalidRequest)
  if (value.sessionId !== undefined && (typeof value.sessionId !== 'string' || !DIAGNOSTIC_SESSION_ID.test(value.sessionId))) throw new Error(ErrorCode.invalidRequest)
  return [{
    method,
    ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId as string }),
    transport: diagnosticChoice(value.transport, ['local', 'relay'] as const),
    timeoutMs: integer(value.timeoutMs, ErrorCode.invalidRequest, 1),
    elapsedMs: integer(value.elapsedMs, ErrorCode.invalidRequest, 0),
  }]
}

function diagnosticRect(value: unknown): BrowserBounds {
  const rect = record(value, ErrorCode.invalidRequest)
  const number = (key: string): number => {
    const n = rect[key]
    if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > DIAGNOSTIC_COORDINATE_LIMIT) throw new Error(ErrorCode.invalidRequest)
    return n
  }
  const result = { x: number('x'), y: number('y'), width: number('width'), height: number('height') }
  if (result.width < 0 || result.height < 0) throw new Error(ErrorCode.invalidRequest)
  return result
}

/** 重建白名单字段，避免 DOM 内容或整页数据被附带写进日志。 */
function nativeViewportDiagnostic(args: unknown[]): [NativeViewportDiagnostic] {
  const value = record(args[0], ErrorCode.invalidRequest)
  const label = (v: unknown) => text(v, ErrorCode.invalidRequest, DIAGNOSTIC_LABEL_LIMIT)
  let obstruction: NativeViewportDiagnostic['obstruction'] = null
  if (value.obstruction !== null) {
    const source = record(value.obstruction, ErrorCode.invalidRequest)
    const element = record(source.element, ErrorCode.invalidRequest), style = record(source.style, ErrorCode.invalidRequest)
    obstruction = {
      reason: diagnosticChoice(source.reason, ['sidebar-overlap', 'hit-test', 'pointer-events-none', 'inert'] as const),
      element: { instance: integer(element.instance, ErrorCode.invalidRequest, 1), tag: label(element.tag), role: element.role === null ? null : label(element.role), slot: element.slot === null ? null : label(element.slot), path: text(element.path, ErrorCode.invalidRequest, DIAGNOSTIC_PATH_LIMIT) },
      bounds: diagnosticRect(source.bounds), overlap: diagnosticRect(source.overlap),
      style: { opacity: label(style.opacity), visibility: label(style.visibility), display: label(style.display), pointerEvents: label(style.pointerEvents), zIndex: label(style.zIndex) },
      inert: flag(source.inert, ErrorCode.invalidRequest), open: flag(source.open, ErrorCode.invalidRequest), closed: flag(source.closed, ErrorCode.invalidRequest),
    }
  }
  const state = diagnosticChoice(value.state, ['visible', 'obscured', 'hidden', 'released'] as const)
  if ((state === 'obscured') !== (obstruction !== null)) throw new Error(ErrorCode.invalidRequest)
  return [{
    viewportId: label(value.viewportId), surface: diagnosticChoice(value.surface, ['browser', 'html', 'office'] as const), state,
    viewport: diagnosticRect(value.viewport), snapshotReady: flag(value.snapshotReady, ErrorCode.invalidRequest), obstruction,
  }]
}

/**
 * 设置页读取日志位置；原生视口经可信主 frame 上报显示决策。
 *
 * 系统身份由调用方给：日志模块不该依赖 os-info（那会拉进 Electron app 与原生模块），
 * 也让这里能单测。
 */
export function setupDiagnosticsIpc(runtimeStatus: () => string, platform: () => Pick<DiagnosticsSnapshot, 'osName' | 'osVersion' | 'hostname'>): void {
  handle('diagnostics:acp-timeout', acpTimeoutDiagnostic, (event, diagnostic) => {
    writeLog('warn', 'main', `[acp-timeout] ${JSON.stringify({ windowId: trustedWindow(event).id, ...diagnostic })}`)
  })
  handle('diagnostics:session-read', sessionReadDiagnostic, (event, diagnostic) => {
    const level = diagnostic.event === 'failed' || diagnostic.event === 'slow' ? 'warn' : 'info'
    writeLog(level, 'main', `[session-read] ${JSON.stringify({ windowId: trustedWindow(event).id, ...diagnostic })}`)
  })
  handle('diagnostics:native-viewport', nativeViewportDiagnostic, (event, diagnostic) => {
    writeLog('info', 'main', `[native-viewport] ${JSON.stringify({ windowId: trustedWindow(event).id, ...diagnostic })}`)
  })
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
    ...platform(),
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
