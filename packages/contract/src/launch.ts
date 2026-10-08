import { fork, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { Normalizer } from './normalize.ts'
import { Wire, type WireOptions } from './wire.ts'

// 起一个被测的 runtime 进程。TS 内核：fork packages/runtime/src/index.ts，parentPort 由
// parent-port-shim 在 fork 的 IPC 上模拟，和 Electron 宿主一样发 init、收 ready。
// CONTRACT_KERNEL=go 时起 Go 内核（apps/runtime）：像桌面宿主一样 stdin 第一行交 init（含 token），stdout 状态行报端口；
// 二进制默认取 pnpm runtime:go 编到 apps/desktop/resources/bin/<os>-<arch>/ 的那份，MONKEYAI_RUNTIME_BIN 可以指定别的。
// 引擎是假引擎（packages/runtime/src/test-helpers/fake-engine.ts），用一个包装脚本当作引擎可执行文件交给 --engine-bin。
// 场景与金样对两个内核相同。

const RUNTIME_ENTRY = fileURLToPath(new URL('../../runtime/src/index.ts', import.meta.url))
const PARENT_PORT_SHIM = fileURLToPath(new URL('../../runtime/src/test-helpers/parent-port-shim.ts', import.meta.url))
export const FAKE_ENGINE = fileURLToPath(new URL('../../runtime/src/test-helpers/fake-engine.ts', import.meta.url))
/** 被测内核：ts（默认）或 go */
export const KERNEL = process.env.CONTRACT_KERNEL === 'go' ? 'go' : 'ts'
const OS_NAMES: Record<string, string> = { darwin: 'mac', win32: 'win', linux: 'linux' }
const TARGET = `${OS_NAMES[process.platform] ?? process.platform}-${process.arch}`
const GO_BIN = process.env.MONKEYAI_RUNTIME_BIN || fileURLToPath(new URL(`../../../apps/desktop/resources/bin/${TARGET}/monkeyai-runtime${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))

/** 开发者 shell 里导出的 FAKE_ENGINE_*、MONKEYAI_*、OHMYAGENT_* 不能改变被测进程的行为：只传基本的几项（Windows 上 cmd.exe 跑包装脚本还要 COMSPEC、PATHEXT、SYSTEMDRIVE） */
const INHERITED_ENV = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'SYSTEMDRIVE', 'USERPROFILE', 'COMSPEC', 'PATHEXT']
function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(INHERITED_ENV.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])))
}

/** 页面来源；只有它能带 Origin 连 /acp */
export const WEB_ORIGIN = 'app://monkeyai'
export const DATA_KEY = Buffer.alloc(32, 7).toString('base64')
/** 引擎剧本里 tool:/agent:/background: 这些用 randomUUID 前 8 位当 id */
const FAKE_ENGINE_IDS = { pattern: /\b(tc-child|tc-resume|tc|agent|sub|proc)-[0-9a-f]{8}\b/g }

export interface LaunchOptions {
  /** 控制面地址；省略时没有账号（只有本机功能） */
  serverUrl?: string
  userId?: string
  /** init 里交给 runtime 的凭据（刚登录的 token） */
  credentials?: Record<string, unknown>
  /** 给 runtime 进程（以及它拉起的假引擎）加的环境变量 */
  env?: Record<string, string>
  /** 先把这个目录复制成 profile（读旧数据的场景） */
  profileFrom?: string
  /** 复用已有的根目录（重启后接着用同一个 profile） */
  root?: string
  /** 被测内核；省略时按 CONTRACT_KERNEL（能力进程的集成测试固定起 Go 内核） */
  kernel?: 'go' | 'ts'
}

export interface RuntimeProcess {
  root: string
  profileDir: string
  workspace: string
  endpoint: RuntimeEndpoint
  version: string
  /** runtime 的 stdout 与 stderr */
  logs(): string
  /** 假引擎收发的每条消息 */
  engineLog(): { direction: 'in' | 'out'; message: Record<string, unknown> }[]
  connect(options?: WireOptions): Promise<Wire>
  /** 把这次运行里会变的值换成占位符 */
  normalizer(): Normalizer
  /** 像宿主退出那样断开：runtime 收尾后自行退出 */
  stop(): Promise<number | null>
  /** 结束进程并删掉临时目录（root 是外面给的就不删） */
  dispose(): Promise<void>
}

export async function launchRuntime(options: LaunchOptions = {}): Promise<RuntimeProcess> {
  const root = options.root ?? realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-contract-')))
  const profileDir = join(root, 'profile')
  const workspace = join(root, 'workspace')
  const bin = join(root, 'bin')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(bin, { recursive: true })
  if (options.profileFrom && !existsSync(profileDir)) cpSync(options.profileFrom, profileDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  // 假引擎的包装脚本：Windows 上是 .cmd（Go 内核经 os/exec 起它，cmd.exe 隐式执行；TS 内核的 Node spawn 不接受 .cmd，Windows 只跑 Go 内核），其他平台是 sh
  const engine = join(bin, process.platform === 'win32' ? 'ohmyagent.cmd' : 'ohmyagent')
  if (process.platform === 'win32') writeFileSync(engine, `@echo off\r\n"${process.execPath}" "${FAKE_ENGINE}" %*\r\n`)
  else writeFileSync(engine, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_ENGINE}" "$@"\n`)
  chmodSync(engine, 0o755)
  const engineLogFile = join(root, 'engine.log')

  const init = {
    type: 'init',
    serverUrl: options.serverUrl ?? null,
    userId: options.userId ?? (options.serverUrl ? 'owner' : ''),
    deviceName: 'contract',
    dataKey: DATA_KEY,
    clientVersion: 'contract',
    platform: 'desktop',
    webOrigin: WEB_ORIGIN,
    ...(options.credentials ? { credentials: options.credentials } : {}),
  }
  const env = { ...inheritedEnv(), FAKE_ENGINE_LOG: engineLogFile, ...options.env }
  const kernel = options.kernel ?? KERNEL
  let output = ''
  let proc: ChildProcess
  let ready: Promise<{ version: string; http: { port: number; token: string } }>
  if (kernel === 'go') {
    // Go 内核：token 由宿主生成、随 init 经 stdin 交过去；stdout 一行一个状态事件
    if (!existsSync(GO_BIN)) throw new Error(`Go runtime binary not found at ${GO_BIN}: run pnpm runtime:go first (or point MONKEYAI_RUNTIME_BIN at one)`)
    const token = randomBytes(32).toString('base64url')
    proc = spawn(GO_BIN, ['serve', '--profile-dir', profileDir, '--engine-bin', engine], { stdio: ['pipe', 'pipe', 'pipe'], env })
    proc.stderr!.on('data', (chunk) => (output += chunk))
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`runtime not ready in 30s:\n${output}`)), 30_000)
      let pending = ''
      proc.stdout!.on('data', (chunk) => {
        pending += chunk
        let newline: number
        while ((newline = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, newline)
          pending = pending.slice(newline + 1)
          output += line + '\n'
          let event: { event?: string; version?: string; port?: number }
          try { event = JSON.parse(line) } catch { continue }
          if (event.event !== 'ready' || typeof event.port !== 'number') continue
          clearTimeout(timer)
          resolve({ version: event.version ?? '', http: { port: event.port, token } })
        }
      })
      proc.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`runtime exited with ${code} before ready:\n${output}`))
      })
    })
    proc.stdin!.write(JSON.stringify({ ...init, token }) + '\n')
  } else {
    proc = fork(RUNTIME_ENTRY, ['--profile-dir', profileDir, '--engine-bin', engine], {
      execArgv: ['--import', PARENT_PORT_SHIM],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env,
    })
    proc.stdout!.on('data', (chunk) => (output += chunk))
    proc.stderr!.on('data', (chunk) => (output += chunk))
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`runtime not ready in 30s:\n${output}`)), 30_000)
      proc.on('message', (message: { type?: string; version: string; http: { port: number; token: string } }) => {
        if (message.type !== 'ready') return
        clearTimeout(timer)
        resolve(message)
      })
      proc.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`runtime exited with ${code} before ready:\n${output}`))
      })
    })
    proc.send(init)
  }
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  const { version, http } = await ready
  const endpoint: RuntimeEndpoint = { httpBase: `http://127.0.0.1:${http.port}`, token: http.token }
  const wires: Wire[] = []
  let disposed = false
  const stop = async () => {
    for (const wire of wires) await wire.close().catch(() => {})
    // 像宿主退出那样断开：TS 内核是 IPC 断开，Go 内核是 stdin 关闭
    if (kernel === 'go') proc.stdin?.end()
    else if (proc.connected) proc.disconnect()
    return exited
  }
  return {
    root,
    profileDir,
    workspace,
    endpoint,
    version,
    logs: () => output,
    engineLog: () => existsSync(engineLogFile) ? readFileSync(engineLogFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [],
    async connect(wireOptions) {
      const wire = await Wire.connect(endpoint, wireOptions)
      wires.push(wire)
      return wire
    },
    normalizer: () => new Normalizer([FAKE_ENGINE_IDS])
      .literal(root, '<root>')
      .literal(endpoint.httpBase, 'http://127.0.0.1:<port>')
      .literal(`127.0.0.1:${http.port}`, '127.0.0.1:<port>')
      .literal(http.token, '<token>')
      .literal(version, '<version>')
      .literal(options.serverUrl ?? '', '<server>'),
    stop,
    async dispose() {
      if (disposed) return
      disposed = true
      await Promise.race([stop(), new Promise((resolve) => setTimeout(resolve, 10_000))])
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
      if (!options.root) rmSync(root, { recursive: true, force: true })
    },
  }
}
