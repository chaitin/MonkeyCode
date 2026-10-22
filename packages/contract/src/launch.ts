/**
 * [INPUT]: 依赖运行时二进制、宿主握手与测试连接。
 * [OUTPUT]: 提供隔离测试运行时启动器，清理进程、连接与关闭期限计时器。
 * [POS]: 黑盒契约测试的进程边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { Normalizer } from './normalize.ts'
import { Wire, type WireOptions } from './wire.ts'

// 起一个被测的 runtime 进程（Go 内核，apps/runtime）：像桌面宿主一样 stdin 第一行交 init（含 token），stdout 状态行报端口。
// 二进制默认取 pnpm runtime:go 编到 apps/desktop/resources/bin/<os>-<arch>/ 的那份，MONKEYAI_RUNTIME_BIN 可以指定别的。
// 引擎缺省是假引擎（src/fake-engine.ts），用一个包装脚本当作引擎可执行文件交给 --engine-bin；
// engineBin 给了就用那个真引擎（engine/ 下的实引擎场景用随桌面端分发的 ohmyagent）。

export const FAKE_ENGINE = fileURLToPath(new URL('./fake-engine.ts', import.meta.url))
const OS_NAMES: Record<string, string> = { darwin: 'mac', win32: 'win', linux: 'linux' }
const TARGET = `${OS_NAMES[process.platform] ?? process.platform}-${process.arch}`
const EXE = process.platform === 'win32' ? '.exe' : ''
/** 随桌面端分发的二进制目录：Go 内核与引擎都编到这里 */
export const RESOURCE_BIN = fileURLToPath(new URL(`../../../apps/desktop/resources/bin/${TARGET}/`, import.meta.url))
const GO_BIN = process.env.MONKEYAI_RUNTIME_BIN || join(RESOURCE_BIN, 'monkeyai-runtime' + EXE)
/** 随桌面端分发的真引擎（pnpm engine 编出来） */
export const ENGINE_BIN = join(RESOURCE_BIN, 'ohmyagent' + EXE)

/**
 * 开发者 shell 里导出的 FAKE_ENGINE_*、MONKEYAI_*、OHMYAGENT_* 不能改变被测进程的行为：只传基本的几项（Windows 上 cmd.exe 跑包装脚本还要 COMSPEC、PATHEXT、SYSTEMDRIVE）。
 * GORACE 只影响 -race 编出的运行时把竞争报告写到哪（pnpm contract:race），不改变行为
 */
const INHERITED_ENV = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'SYSTEMDRIVE', 'USERPROFILE', 'COMSPEC', 'PATHEXT', 'GORACE']
function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(INHERITED_ENV.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])))
}

/** 页面来源；只有它能带 Origin 连 /acp */
export const WEB_ORIGIN = 'app://monkeyai'
export const DATA_KEY = Buffer.alloc(32, 7).toString('base64')
/** 引擎剧本里 tool:/agent:/background: 这些用 randomUUID 前 8 位当 id */
const FAKE_ENGINE_IDS = { pattern: /\b(tc-child|tc-resume|tc|agent|sub|proc)-[0-9a-f]{8}\b/g }

export interface LaunchOptions {
  /** Enable device-bound reporting scenarios; omitted for legacy-server contracts. */
  machineId?: string
  /** 控制面地址；省略时没有账号（只有本机功能） */
  serverUrl?: string
  userId?: string
  /** init 里交给 runtime 的凭据（刚登录的 token） */
  credentials?: Record<string, unknown>
  /** 给 runtime 进程（以及它拉起的引擎）加的环境变量 */
  env?: Record<string, string>
  /** 先把这个目录复制成 profile（读旧数据的场景） */
  profileFrom?: string
  /** 复用已有的根目录（重启后接着用同一个 profile） */
  root?: string
  /** 用这个引擎可执行文件而不是假引擎（实引擎场景） */
  engineBin?: string
}

export interface RuntimeProcess {
  root: string
  profileDir: string
  workspace: string
  endpoint: RuntimeEndpoint
  version: string
  /** runtime 的 stdout 与 stderr */
  logs(): string
  /** 假引擎收发的每条消息（真引擎时为空） */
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
  if (!existsSync(GO_BIN)) throw new Error(`Go runtime binary not found at ${GO_BIN}: run pnpm runtime:go first (or point MONKEYAI_RUNTIME_BIN at one)`)
  if (options.engineBin && !existsSync(options.engineBin)) throw new Error(`engine binary not found at ${options.engineBin}`)
  const root = options.root ?? realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-contract-')))
  const profileDir = join(root, 'profile')
  const workspace = join(root, 'workspace')
  const bin = join(root, 'bin')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(bin, { recursive: true })
  if (options.profileFrom && !existsSync(profileDir)) cpSync(options.profileFrom, profileDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  let engine = options.engineBin
  if (!engine) {
    // 假引擎的包装脚本：Windows 上是 .cmd（Go 内核经 os/exec 起它，cmd.exe 隐式执行），其他平台是 sh
    engine = join(bin, process.platform === 'win32' ? 'ohmyagent.cmd' : 'ohmyagent')
    if (process.platform === 'win32') writeFileSync(engine, `@echo off\r\n"${process.execPath}" "${FAKE_ENGINE}" %*\r\n`)
    else writeFileSync(engine, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_ENGINE}" "$@"\n`)
    chmodSync(engine, 0o755)
  }
  const engineLogFile = join(root, 'engine.log')

  const init = {
    type: 'init',
    serverUrl: options.serverUrl ?? null,
    userId: options.userId ?? (options.serverUrl ? 'owner' : ''),
    deviceName: 'contract',
    ...(options.machineId ? { machineId: options.machineId, device: { platform: 'linux', os_version: 'contract', arch: 'arm64' } } : {}),
    dataKey: DATA_KEY,
    clientVersion: 'contract',
    platform: 'desktop',
    webOrigin: WEB_ORIGIN,
    ...(options.credentials ? { credentials: options.credentials } : {}),
  }
  const env = { ...inheritedEnv(), FAKE_ENGINE_LOG: engineLogFile, ...options.env }
  let output = ''
  // token 由宿主生成、随 init 经 stdin 交过去；stdout 一行一个状态事件
  const token = randomBytes(32).toString('base64url')
  const proc: ChildProcess = spawn(GO_BIN, ['serve', '--profile-dir', profileDir, '--engine-bin', engine], { stdio: ['pipe', 'pipe', 'pipe'], env })
  proc.stderr!.on('data', (chunk) => (output += chunk))
  const ready = new Promise<{ version: string; http: { port: number; token: string } }>((resolve, reject) => {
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
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  const { version, http } = await ready
  const endpoint: RuntimeEndpoint = { httpBase: `http://127.0.0.1:${http.port}`, token: http.token }
  const wires: Wire[] = []
  let disposed = false
  const stop = async () => {
    for (const wire of wires) await wire.close().catch(() => {})
    // 像宿主退出那样断开：关 stdin
    proc.stdin?.end()
    return exited
  }
  return {
    root,
    profileDir,
    workspace,
    endpoint,
    version,
    logs: () => output,
    engineLog: () => {
      if (!existsSync(engineLogFile)) return []
      const lines = readFileSync(engineLogFile, 'utf8').split('\n').filter(Boolean)
      const entries: { direction: 'in' | 'out'; message: Record<string, unknown> }[] = []
      for (const [index, line] of lines.entries()) {
        try {
          entries.push(JSON.parse(line))
        } catch (error) {
          // 假引擎是边跑边追加写，测试又在 until() 里高频轮询：最后一行可能只落了一半
          // （race 构建下写入窗口更长，实测撞出过 Unterminated string）。中间行解析失败仍然抛出，
          // 那是真的损坏，不能被这里放过。
          if (index === lines.length - 1) break
          throw error
        }
      }
      return entries
    },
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
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([stop(), new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000) })])
      } finally {
        clearTimeout(timer)
      }
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
      await exited
      if (!options.root) rmSync(root, { recursive: true, force: true })
    },
  }
}
