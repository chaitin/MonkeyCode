/**
 * [INPUT]: 依赖 runtime-bin 的进程入口、日志适配器、账号传入的登录选项与服务端地址解析。
 * [OUTPUT]: 提供 runLogin、runLogout、macOS 登录浏览器查询、指定应用打开与 Windows 系统选择器、LoginError 和登录目标类型。
 * [POS]: 桌面与 runtime 登录子命令的协议边界；传递页面选项与宿主解析出的服务端地址，token 始终留在 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import type { AuthUser, DesktopLocale, LoginBrowser } from '@monkeyai/host-bridge'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import { runtimeOutputLogger } from './logging'
import { runtimeSpawnEnv } from './runtime-env'
import { resolutionEnv } from './server-addresses'
import { runtimeBin } from './runtime-bin'

// 登录与退出登录是 Go 运行时的两个子命令（docs/RUNTIME-ARCHITECTURE.md 第 7 节）：main 只拉起它、经 stdin 交数据密钥、
// 按 stdout 的事件行推进。token 从头到尾在运行时手里，main 看不到。
//
//   login：authorize（main 开系统浏览器）→ user（登录的是谁；main 据此定下 profile 目录与数据密钥，写 save 行）→ done。
//          stdin 一关运行时就取消并撤销已拿到的 token；save 行写出去之后只剩本机落盘，取消不再打断。
//   logout：init 行交数据密钥，运行时撤销网关密钥与 token、删凭据文件；失败也当做完，文件由调用方兜底删。

/** 登录完成后 main 定下的落盘位置 */
export interface LoginTarget {
  profileDir: string
  /** base64 的 32 字节数据密钥 */
  dataKey: string
}

export interface LoginOptions {
  server: string
  lang: DesktopLocale
  /** 宿主已注册系统协议时，回调页提供打开桌面端的提示 */
  desktopReturn?: string
  signal: AbortSignal
  /** 授权地址：main 用系统浏览器打开 */
  authorize(url: string): void
  /** 授权完成、知道登录的是谁之后：定下这个用户的 profile 与数据密钥；抛错则不落盘、已拿到的 token 撤销 */
  target(user: AuthUser): Promise<LoginTarget>
}

/** 运行时报的失败原因（错误码，不含服务端的描述文字）；取消与超时另有共享错误码 */
export class LoginError extends Error {
  constructor(public readonly reason: string) {
    super(reason)
    this.name = 'LoginError'
  }
}

/** 运行时自己的登录超时是 5 分钟；这里再宽一点兜底，免得它卡死后登录页一直转 */
const LOGIN_DEADLINE_MS = 6 * 60_000
/** 取消后等它自己退出的时间，过了强杀 */
const CANCEL_KILL_MS = 3_000
const LOGOUT_TIMEOUT_MS = 35_000

/** stdout 按行切，每行一个 JSON 事件；切不出来的交给日志 */
function lines(proc: ChildProcess, onLine: (line: string) => void, onOther: (line: string) => void): void {
  let pending = ''
  const consume = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    if (trimmed.startsWith('{')) onLine(trimmed)
    else onOther(trimmed)
  }
  proc.stdout?.on('data', (chunk: Buffer) => {
    pending += String(chunk)
    let newline: number
    while ((newline = pending.indexOf('\n')) !== -1) {
      consume(pending.slice(0, newline))
      pending = pending.slice(newline + 1)
    }
  })
  proc.stdout?.on('end', () => consume(pending))
}

function isUser(value: unknown): value is AuthUser {
  const user = value as AuthUser | null
  return Boolean(user && typeof user === 'object' && typeof user.id === 'string' && user.id && typeof user.name === 'string')
}

function launch(args: string[], extra?: Record<string, string>): ChildProcess {
  const proc = spawn(runtimeBin(), args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...runtimeSpawnEnv(extra) })
  const stderr = runtimeOutputLogger('stderr')
  proc.stderr?.on('data', (chunk: Buffer) => stderr.write(chunk))
  proc.on('exit', () => stderr.flush())
  // 运行时已经退出时再写 stdin 会 EPIPE，不算事
  proc.stdin?.on('error', () => {})
  return proc
}

export async function runLogin(options: LoginOptions): Promise<AuthUser> {
  // 鸿蒙上系统解析器给不了内网域名：先让宿主用 Chromium 解析，再把地址交给运行时。
  // 解析不出来就不带变量，运行时的既有行为不变。
  const extra = await resolutionEnv(options.server)
  // 已经取消的登录连进程都不起
  if (options.signal.aborted) throw new CodedError(ErrorCode.loginCancelled)
  return new Promise<AuthUser>((resolve, reject) => {
    let proc: ChildProcess
    try {
      proc = launch(['login', '--server', options.server, '--no-browser', '--lang', options.lang, ...(options.desktopReturn ? ['--desktop-return', options.desktopReturn] : [])], extra)
    } catch (error) {
      console.error(`[main] runtime login could not start: ${(error as Error).message}`)
      reject(new LoginError(ErrorCode.runtimeUnavailable))
      return
    }
    const stdout = runtimeOutputLogger('stdout')
    let settled = false
    let saved = false
    const timers: NodeJS.Timeout[] = []
    const finish = (outcome: { user: AuthUser } | { error: Error }) => {
      if (settled) return
      settled = true
      for (const timer of timers) clearTimeout(timer)
      options.signal.removeEventListener('abort', cancel)
      if ('user' in outcome) resolve(outcome.user)
      else {
        reject(outcome.error)
        // 失败或取消：关掉 stdin 让它收尾（撤销已拿到的 token），赖着不走就强杀
        proc.stdin?.end()
        timers.push(setTimeout(() => { if (proc.exitCode === null) proc.kill('SIGKILL') }, CANCEL_KILL_MS))
      }
    }
    const cancel = () => {
      // save 行已经写出去：只剩本机落盘，让它做完，否则凭据文件和账号索引会对不上
      if (!saved) finish({ error: new CodedError(ErrorCode.loginCancelled) })
    }
    options.signal.addEventListener('abort', cancel, { once: true })
    timers.push(setTimeout(() => finish({ error: new CodedError(ErrorCode.loginTimeout) }), LOGIN_DEADLINE_MS))
    proc.on('error', error => {
      console.error(`[main] runtime login could not start: ${error.message}`)
      finish({ error: new LoginError(ErrorCode.runtimeUnavailable) })
    })
    // 没有结论就退出了：等 stdio 都关上（close）再下结论，exit 时 stdout 里的 done/error 行可能还没读到
    let exitCode: number | null = null
    proc.on('exit', code => { exitCode = code })
    proc.on('close', code => {
      stdout.flush()
      if (!settled) finish({ error: new LoginError((code ?? exitCode) === null ? 'runtime_killed' : ErrorCode.runtimeExited) })
    })
    lines(proc, line => {
      if (settled) return
      let event: { event?: unknown; url?: unknown; user?: unknown; reason?: unknown }
      try { event = JSON.parse(line) } catch { stdout.write(line + '\n'); return }
      if (event.event === 'authorize') {
        if (typeof event.url === 'string' && /^https?:\/\//.test(event.url)) options.authorize(event.url)
        else finish({ error: new LoginError('invalid_authorize_url') })
      } else if (event.event === 'user') {
        if (!isUser(event.user)) { finish({ error: new LoginError('invalid_user') }); return }
        void options.target(event.user).then(target => {
          if (settled) return
          saved = true
          proc.stdin?.write(JSON.stringify({ type: 'save', profileDir: target.profileDir, dataKey: target.dataKey }) + '\n')
        }, (error: unknown) => finish({ error: error instanceof Error ? error : new Error(String(error)) }))
      } else if (event.event === 'done') {
        if (isUser(event.user)) finish({ user: event.user })
        else finish({ error: new LoginError('invalid_user') })
      } else if (event.event === 'error') {
        const reason = typeof event.reason === 'string' && event.reason ? event.reason : 'login_failed'
        if (reason === 'cancelled') finish({ error: new CodedError(ErrorCode.loginCancelled) })
        else if (reason === 'timeout') finish({ error: new CodedError(ErrorCode.loginTimeout) })
        else finish({ error: new LoginError(reason) })
      }
    }, line => stdout.write(line + '\n'))
    proc.stdin?.write(JSON.stringify({ type: 'init' }) + '\n')
  })
}

/** 授权参数只走 stdin。登录结束时同时中止查询、打开或系统选择器。 */
function browserCommand(args: string[], input: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(runtimeBin(), ['choose-login-browser', ...args], { windowsHide: true, signal }, (error, stdout) => {
      if (error && !signal.aborted) reject(new Error(ErrorCode.loginBrowserPickerFailed))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => { /* 子进程提前退出由回调报告。 */ })
    child.stdin?.end(input)
  })
}

export async function listLoginBrowsers(url: string, signal: AbortSignal): Promise<LoginBrowser[]> {
  if (process.platform !== 'darwin') throw new Error(ErrorCode.invalidRequest)
  const output = await browserCommand(['list'], JSON.stringify({ url }), signal)
  if (signal.aborted) throw new CodedError(ErrorCode.loginCancelled)
  const result: unknown = JSON.parse(output)
  if (!Array.isArray(result) || !result.every(item => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.isDefault === 'boolean')) {
    throw new Error(ErrorCode.loginBrowserPickerFailed)
  }
  return result
}

export async function openLoginBrowser(url: string, signal: AbortSignal, browserId?: string): Promise<void> {
  if (process.platform === 'darwin' && browserId) {
    await browserCommand(['open'], JSON.stringify({ url, id: browserId }), signal)
  } else if (process.platform === 'win32' && browserId === undefined) {
    await browserCommand([], url, signal)
  } else {
    throw new Error(ErrorCode.invalidRequest)
  }
}

/** 让运行时撤销这个 profile 保管的凭据并删掉文件；做不到也返回（调用方删文件兜底），只记日志 */
export async function runLogout(profileDir: string, dataKey: string, server: string): Promise<void> {
  // 撤销要连服务端，鸿蒙上同样需要宿主解析出的地址。
  const extra = await resolutionEnv(server)
  return new Promise<void>(resolve => {
    let proc: ChildProcess
    try {
      proc = launch(['logout', '--profile-dir', profileDir, ...(server ? ['--server', server] : [])], extra)
    } catch (error) {
      console.warn(`[main] runtime logout could not start: ${(error as Error).message}`)
      resolve()
      return
    }
    const stdout = runtimeOutputLogger('stdout')
    let done = false
    const finish = (note?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (note) console.warn(`[main] runtime logout ${note}`)
      resolve()
    }
    const timer = setTimeout(() => { proc.kill('SIGKILL'); finish('timed out') }, LOGOUT_TIMEOUT_MS)
    proc.on('error', error => finish(`could not start: ${error.message}`))
    proc.on('close', code => { stdout.flush(); finish(code === 0 ? undefined : `exited with code ${code}`) })
    lines(proc, line => stdout.write(line + '\n'), line => stdout.write(line + '\n'))
    proc.stdin?.write(JSON.stringify({ type: 'init', dataKey }) + '\n')
    proc.stdin?.end()
  })
}
