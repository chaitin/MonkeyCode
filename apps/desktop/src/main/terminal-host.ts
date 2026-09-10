import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { IPty, IPtyForkOptions } from 'node-pty'
import type { TerminalEvent, TerminalState, WorkspaceScope } from '@monkeyai/host-bridge'

type Spawn = (file: string, args: string[], options: IPtyForkOptions) => IPty
interface TerminalEntry {
  state: TerminalState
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
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 500 || rows < 1 || rows > 300) throw new Error('invalid_terminal_size')
}

function nativeSpawn(...args: Parameters<Spawn>): IPty {
  // 保留 asar 模块路径，node-pty 自己将 spawn-helper 定位到 asar.unpacked。
  const pty = require('node-pty') as { spawn: Spawn }
  return pty.spawn(...args)
}

export class TerminalHost {
  private terminals = new Map<string, TerminalEntry>()
  private readonly spawn: Spawn
  constructor(spawn: Spawn = nativeSpawn) {
    this.spawn = spawn
  }
  private key(scope: WorkspaceScope, ownerId: number) {
    return `${ownerId}:${scope.accountId}:${scope.sessionId}`
  }

  open(scope: WorkspaceScope, ownerId: number, cwd: string, cols: number, rows: number, send: (event: TerminalEvent) => void, attachmentId: string = randomUUID()): TerminalState {
    if (typeof attachmentId !== 'string' || !attachmentId || attachmentId.length > 128) throw new Error('invalid_terminal_attachment')
    scope = { accountId: scope.accountId, sessionId: scope.sessionId }
    dimensions(cols, rows)
    const key = this.key(scope, ownerId),
      existing = this.terminals.get(key)
    if (existing) {
      existing.send = send
      existing.attachmentId = attachmentId
      existing.streaming = true
      this.drain(existing)
      return { ...existing.state }
    }
    const shell = process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : process.env.SHELL || '/bin/sh'
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
    for (const key of Object.keys(env))
      if (key.startsWith('MONKEYAI_') || ['ELECTRON_RUN_AS_NODE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE'].includes(key)) delete env[key]
    const pty = this.spawn(shell, process.platform === 'win32' ? [] : ['-l'], { name: 'xterm-256color', cwd, cols, rows, env })
    const entry: TerminalEntry = {
      pty,
      ownerId,
      send,
      attachmentId,
      streaming: true,
      paused: false,
      pending: new Map(),
      queued: 0,
      state: { ...scope, id: randomUUID(), cwd, title: basename(shell), output: '', sequence: 0, running: true },
    }
    this.terminals.set(key, entry)
    pty.onData((data) => {
      if (this.terminals.get(key) !== entry) return
      const next = entry.state.output + data
      entry.state.output = next.length > MAX_OUTPUT ? next.slice(next.indexOf('\n', next.length - MAX_OUTPUT) + 1 || next.length - MAX_OUTPUT) : next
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
    return { ...entry.state }
  }

  private get(scope: WorkspaceScope, ownerId: number, id: string): TerminalEntry {
    const entry = this.terminals.get(this.key(scope, ownerId))
    if (!entry || entry.state.id !== id) throw new Error('terminal_not_found')
    return entry
  }
  write(scope: WorkspaceScope, ownerId: number, id: string, data: string): void {
    if (typeof data !== 'string' || data.length > 65536) throw new Error('invalid_terminal_input')
    const entry = this.get(scope, ownerId, id)
    if (!entry.state.running) throw new Error('terminal_exited')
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
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > entry.state.sequence) throw new Error('invalid_terminal_sequence')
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
