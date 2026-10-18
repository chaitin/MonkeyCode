/**
 * [INPUT]: 依赖 node-pty、入口提供的终端后端选项、工作区作用域与事件协议。
 * [OUTPUT]: 提供 TerminalHost，维护交互终端的进程、输出缓冲与事件流量。
 * [POS]: 桌面原生终端宿主；终端按窗口、账号和会话隔离，不由 Go runtime 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { IPty, IPtyForkOptions, IWindowsPtyForkOptions } from 'node-pty'
import type { TerminalEvent, TerminalState, WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'

type Spawn = (file: string, args: string[], options: IPtyForkOptions) => IPty
interface TerminalEntry {
  state: TerminalState
  /** 历史输出按块保存，取快照时才拼接；满了以后只丢最早的块，不复制整段 */
  chunks: string[]
  buffered: number
  pty: IPty
  ownerId: number
  attachmentId: string
  streaming: boolean
  paused: boolean
  pending: Map<number, number>
  queued: number
  send(event: TerminalEvent): void
}
const MAX_OUTPUT = 1024 * 1024
const dimensions = (cols: number, rows: number) => {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 500 || rows < 1 || rows > 300) throw new Error(ErrorCode.invalidTerminalSize)
}

function nativeSpawn(...args: Parameters<Spawn>): IPty {
  // 保留 asar 模块路径，node-pty 自己将 spawn-helper 定位到 asar.unpacked。
  const pty = require('node-pty') as { spawn: Spawn }
  return pty.spawn(...args)
}

export class TerminalHost {
  private terminals = new Map<string, TerminalEntry>()
  private readonly spawn: Spawn
  private readonly options: Pick<IWindowsPtyForkOptions, 'useConpty' | 'useConptyDll'>
  constructor(spawn: Spawn = nativeSpawn, options: Pick<IWindowsPtyForkOptions, 'useConpty' | 'useConptyDll'> = {}) {
    this.spawn = spawn
    this.options = options
  }
  private key(scope: WorkspaceScope, ownerId: number) {
    return `${ownerId}:${scope.accountId}:${scope.sessionId}`
  }

  /** 累积一块输出：总量超过上限时从最早的块开始丢，保证保留的部分不少于上限 */
  private append(entry: TerminalEntry, data: string): void {
    entry.chunks.push(data)
    entry.buffered += data.length
    while (entry.chunks.length > 1 && entry.buffered - entry.chunks[0]!.length >= MAX_OUTPUT) entry.buffered -= entry.chunks.shift()!.length
  }

  /** 对外的历史输出：最多 MAX_OUTPUT 个字符，从上限内的第一个完整行开始 */
  private output(entry: TerminalEntry): string {
    const joined = entry.chunks.length === 1 ? entry.chunks[0]! : entry.chunks.join('')
    if (joined.length <= MAX_OUTPUT) return joined
    const start = joined.indexOf('\n', joined.length - MAX_OUTPUT) + 1 || joined.length - MAX_OUTPUT
    return joined.slice(start)
  }

  private snapshot(entry: TerminalEntry): TerminalState {
    return { ...entry.state, output: this.output(entry) }
  }

  open(scope: WorkspaceScope, ownerId: number, cwd: string, cols: number, rows: number, send: (event: TerminalEvent) => void, attachmentId: string = randomUUID()): TerminalState {
    if (typeof attachmentId !== 'string' || !attachmentId || attachmentId.length > 128) throw new Error(ErrorCode.invalidTerminalAttachment)
    scope = { accountId: scope.accountId, sessionId: scope.sessionId }
    dimensions(cols, rows)
    const key = this.key(scope, ownerId),
      existing = this.terminals.get(key)
    if (existing) {
      existing.send = send
      existing.attachmentId = attachmentId
      existing.streaming = true
      this.drain(existing)
      return this.snapshot(existing)
    }
    // 鸿蒙的 /bin 是 /system/bin 的软链，但目录权限 drwxr-x--x 对沙箱不可读；兜底走真实路径
    const fallbackShell = (process.platform as string) === 'ohos' ? '/system/bin/sh' : '/bin/sh'
    const shell = process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : process.env.SHELL || fallbackShell
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
    for (const key of Object.keys(env))
      if (key.startsWith('MONKEYAI_') || ['ELECTRON_RUN_AS_NODE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE'].includes(key)) delete env[key]
    const pty = this.spawn(shell, process.platform === 'win32' ? [] : ['-l'], { ...this.options, name: 'xterm-256color', cwd, cols, rows, env })
    const entry: TerminalEntry = {
      pty,
      ownerId,
      send,
      attachmentId,
      streaming: true,
      paused: false,
      pending: new Map(),
      queued: 0,
      chunks: [],
      buffered: 0,
      state: { ...scope, id: randomUUID(), cwd, title: basename(shell), output: '', sequence: 0, running: true },
    }
    this.terminals.set(key, entry)
    pty.onData((data) => {
      if (this.terminals.get(key) !== entry) return
      this.append(entry, data)
      const sequence = ++entry.state.sequence
      if (entry.streaming) {
        entry.pending.set(sequence, data.length)
        entry.queued += data.length
        if (entry.queued >= 256 * 1024 && !entry.paused && entry.state.running) {
          entry.pty.pause()
          entry.paused = true
        }
        entry.send({ ...scope, id: entry.state.id, sequence, data })
      }
    })
    pty.onExit(({ exitCode }) => {
      if (this.terminals.get(key) !== entry) return
      entry.state.running = false
      entry.state.exitCode = exitCode
      const sequence = ++entry.state.sequence
      if (entry.streaming) entry.send({ ...scope, id: entry.state.id, sequence, exitCode })
    })
    return this.snapshot(entry)
  }

  private get(scope: WorkspaceScope, ownerId: number, id: string): TerminalEntry {
    const entry = this.terminals.get(this.key(scope, ownerId))
    if (!entry || entry.state.id !== id) throw new Error(ErrorCode.terminalNotFound)
    return entry
  }
  write(scope: WorkspaceScope, ownerId: number, id: string, data: string): void {
    if (typeof data !== 'string' || data.length > 65536) throw new Error(ErrorCode.invalidTerminalInput)
    const entry = this.get(scope, ownerId, id)
    if (!entry.state.running) throw new Error(ErrorCode.terminalExited)
    entry.pty.write(data)
  }
  resize(scope: WorkspaceScope, ownerId: number, id: string, cols: number, rows: number): void {
    dimensions(cols, rows)
    const entry = this.get(scope, ownerId, id)
    if (entry.state.running) entry.pty.resize(cols, rows)
  }
  close(scope: WorkspaceScope, ownerId: number, id: string): void {
    const entry = this.get(scope, ownerId, id)
    this.terminals.delete(this.key(scope, ownerId))
    if (entry.state.running) {
      try {
        entry.pty.kill()
      } catch {
        /* 进程可能已退出，仍然移除会话资源 */
      }
    }
  }
  private drain(entry: TerminalEntry): void {
    entry.pending.clear()
    entry.queued = 0
    if (entry.paused && entry.state.running) entry.pty.resume()
    entry.paused = false
  }
  detach(scope: WorkspaceScope, ownerId: number, id: string, attachmentId: string): void {
    const entry = this.get(scope, ownerId, id)
    if (entry.attachmentId !== attachmentId) return
    entry.streaming = false
    this.drain(entry)
  }
  acknowledge(scope: WorkspaceScope, ownerId: number, id: string, sequence: number): void {
    const entry = this.get(scope, ownerId, id)
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > entry.state.sequence) throw new Error(ErrorCode.invalidTerminalSequence)
    for (const [seq, size] of entry.pending)
      if (seq <= sequence) {
        entry.pending.delete(seq)
        entry.queued -= size
      }
    if (entry.paused && entry.queued < 64 * 1024 && entry.state.running) {
      entry.pty.resume()
      entry.paused = false
    }
  }
  release(accountId?: string, sessionId?: string, ownerId?: number): void {
    for (const entry of [...this.terminals.values()]) {
      if ((accountId && entry.state.accountId !== accountId) || (sessionId && entry.state.sessionId !== sessionId) || (ownerId && entry.ownerId !== ownerId)) continue
      this.close(entry.state, entry.ownerId, entry.state.id)
    }
  }
  retainAccount(accountId: string | null): void {
    for (const entry of [...this.terminals.values()]) if (entry.state.accountId !== accountId) this.release(entry.state.accountId)
  }
}
