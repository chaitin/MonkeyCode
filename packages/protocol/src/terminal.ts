/**
 * [INPUT]: 依赖可信 RuntimeEndpoint、设备 UUID 规则及终端版本常量。
 * [OUTPUT]: 提供终端能力、会话内槽位、固定滚动历史、生命周期、数据帧与格式校验；省略槽位兼容默认终端。
 * [POS]: Web、宿主和 Go 终端共用的业务契约；不暴露本机进程句柄。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEVICE_UUID_PATTERN } from './devices.ts'
import type { RuntimeEndpoint } from './runtime-endpoint'
import { RUNTIME_TOKEN_SUBPROTOCOL_PREFIX } from './runtime-endpoint.ts'

export const TERMINAL_VERSION = 1
export const TERMINAL_PROFILE = 'xterm6-unicode15-v2'
export const TERMINAL_SCROLLBACK = 2000
export const TERMINAL_PATH = '/terminal'
export const TERMINAL_SUBPROTOCOL = 'monkeyai.terminal.v1'
export const TERMINAL_INPUT_BYTES = 16 * 1024
export const TERMINAL_FRAME_BYTES = 32 * 1024
export const TERMINAL_INPUT_QUEUE_BYTES = 64 * 1024
export const TERMINAL_MAX_COLS = 500
export const TERMINAL_MAX_ROWS = 300

export interface TerminalCapabilities {
  version: 1
  multiplePerSession?: boolean
  profile: typeof TERMINAL_PROFILE
  runtimeInstanceId: string
  maxTerminals: number
  maxAttachmentsPerTerminal: number
  maxInputBytes: number
}
export interface TerminalSize { cols: number; rows: number }
export interface TerminalIdentity { sessionId: string; runtimeInstanceId: string; terminalId: string }
export interface TerminalOpen extends TerminalIdentity, TerminalSize { expectedRevision: number; slot?: number }
export interface TerminalController { attachmentId: string; name: string }
export type TerminalPhase = 'empty' | 'starting' | 'running' | 'closing' | 'exited' | 'closed' | 'failed'
export interface TerminalState extends TerminalSize {
  runtimeInstanceId: string
  sessionId: string
  slot?: number
  slotRevision: number
  state: TerminalPhase
  deleting: boolean
  terminalId?: string
  title?: string
  cwd?: string
  shell?: string
  initialSize: TerminalSize
  createdAt?: string
  exitCode?: number
  firstSeq: number
  lastSeq: number
  lastError?: string
  controlGeneration: number
  controller?: TerminalController
  controlPending?: boolean
  outputTruncated?: boolean
}
export interface TerminalList { runtimeInstanceId: string; activeCount: number; maxTerminals: number; items: TerminalState[] }
export interface TerminalAttach extends TerminalIdentity {
  type: 'attach'
  viewId: string
  viewGeneration: number
  afterSeq: number
  mode: 'observe' | 'control-if-free'
}
export type TerminalClientFrame = TerminalAttach
  | { type: 'ack'; seq: number }
  | { type: 'input'; inputSeq: number; controlGeneration: number; data: string }
  | ({ type: 'resize'; controlGeneration: number } & TerminalSize)
  | { type: 'claim'; expectedControlGeneration: number }
  | { type: 'release'; controlGeneration: number }
  | { type: 'heartbeat'; nonce: string }
export type TerminalServerFrame =
  | ({ type: 'attached'; attachmentId: string; viewId: string; viewGeneration: number; replayTo: number } & TerminalState)
  | { type: 'output'; seq: number; data: string }
  | ({ type: 'size'; seq: number } & TerminalSize)
  | { type: 'exit'; seq: number; exitCode?: number; reason?: string; outputTruncated?: boolean }
  | { type: 'replay_end'; seq: number }
  | { type: 'input_ack'; inputSeq: number; writtenBytes: number }
  | { type: 'control'; controlGeneration: number; controller?: TerminalController | null; pending: boolean }
  | { type: 'heartbeat'; nonce: string }
  | { type: 'error'; code: string; requestType: string; reason?: string; resource?: string; inputSeq?: number; writtenBytes?: number; outcomeUnknown?: boolean }

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const slot = (value: unknown): boolean => value === undefined || integer(value) && value < 8
const uuidPattern = new RegExp(DEVICE_UUID_PATTERN)
const uuid = (value: unknown): value is string => typeof value === 'string' && uuidPattern.test(value) && value === value.toLowerCase()
export function isTerminalSize(value: unknown): value is TerminalSize {
  return record(value) && integer(value.cols) && value.cols >= 2 && value.cols <= TERMINAL_MAX_COLS && integer(value.rows) && value.rows >= 1 && value.rows <= TERMINAL_MAX_ROWS
}
export function parseTerminalCapabilities(value: unknown): TerminalCapabilities | null {
  if (!record(value) || value.multiplePerSession !== undefined && typeof value.multiplePerSession !== 'boolean' || value.version !== TERMINAL_VERSION || value.profile !== TERMINAL_PROFILE || !uuid(value.runtimeInstanceId)) return null
  if (!integer(value.maxTerminals) || value.maxTerminals < 1 || value.maxTerminals > 8 || !integer(value.maxAttachmentsPerTerminal) || value.maxAttachmentsPerTerminal < 1 || value.maxAttachmentsPerTerminal > 4) return null
  if (!integer(value.maxInputBytes) || value.maxInputBytes < 1 || value.maxInputBytes > TERMINAL_INPUT_BYTES) return null
  return value as unknown as TerminalCapabilities
}
export function isTerminalOpen(value: unknown): value is TerminalOpen {
  return record(value) && slot(value.slot) && isTerminalSize(value) && typeof value.sessionId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value.sessionId) && uuid(value.runtimeInstanceId) && uuid(value.terminalId) && integer(value.expectedRevision)
}
export function runtimeTerminalTarget(endpoint: RuntimeEndpoint, reattach = false): { url: string; protocols: string[] } {
  const url = new URL(TERMINAL_PATH.slice(1), endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  if (reattach) url.searchParams.set('reattach', '1')
  return { url: url.href, protocols: [TERMINAL_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + endpoint.token] }
}

export function isTerminalState(value: unknown): value is TerminalState {
  if (!record(value) || !slot(value.slot) || !uuid(value.runtimeInstanceId) || typeof value.sessionId !== 'string' || !integer(value.slotRevision) || typeof value.deleting !== 'boolean') return false
  if (!['empty', 'starting', 'running', 'closing', 'exited', 'closed', 'failed'].includes(String(value.state))) return false
  if (value.state !== 'empty' && (!uuid(value.terminalId) || !isTerminalSize(value) || !isTerminalSize(value.initialSize))) return false
  if (!integer(value.firstSeq) || !integer(value.lastSeq) || value.firstSeq > value.lastSeq + 1 || !integer(value.controlGeneration)) return false
  if (value.controller !== undefined && value.controller !== null && (!record(value.controller) || !uuid(value.controller.attachmentId) || typeof value.controller.name !== 'string')) return false
  return ['title', 'cwd', 'shell', 'createdAt', 'lastError'].every(key => value[key] === undefined || typeof value[key] === 'string')
    && (value.exitCode === undefined || typeof value.exitCode === 'number' && Number.isSafeInteger(value.exitCode))
    && ['controlPending', 'outputTruncated'].every(key => value[key] === undefined || typeof value[key] === 'boolean')
}

export function parseTerminalList(value: unknown): TerminalList | null {
  if (!record(value) || !uuid(value.runtimeInstanceId) || !integer(value.maxTerminals) || value.maxTerminals < 1 || value.maxTerminals > 8
    || !integer(value.activeCount) || value.activeCount > value.maxTerminals || !Array.isArray(value.items) || value.items.length !== value.activeCount) return null
  const sessions = new Set<string>(), terminals = new Set<string>()
  for (const item of value.items) {
    if (!isTerminalState(item) || item.runtimeInstanceId !== value.runtimeInstanceId || !item.terminalId || !['starting', 'running', 'closing'].includes(item.state) || sessions.has(JSON.stringify([item.sessionId, item.slot ?? 0])) || terminals.has(item.terminalId)) return null
    sessions.add(JSON.stringify([item.sessionId, item.slot ?? 0])); terminals.add(item.terminalId)
  }
  return value as unknown as TerminalList
}

export function parseTerminalFrame(value: unknown): TerminalServerFrame | null {
  if (!record(value)) return null
  let valid = false
  switch (value.type) {
    case 'attached': valid = isTerminalState(value) && uuid(value.attachmentId) && uuid(value.viewId) && integer(value.viewGeneration) && integer(value.replayTo) && value.replayTo <= value.lastSeq; break
    case 'output': valid = integer(value.seq) && value.seq > 0 && typeof value.data === 'string' && value.data.length <= 21848; break
    case 'size': valid = integer(value.seq) && value.seq > 0 && isTerminalSize(value); break
    case 'exit': valid = integer(value.seq) && value.seq > 0 && (value.exitCode === undefined || typeof value.exitCode === 'number' && Number.isSafeInteger(value.exitCode)) && (value.reason === undefined || typeof value.reason === 'string') && (value.outputTruncated === undefined || typeof value.outputTruncated === 'boolean'); break
    case 'replay_end': valid = integer(value.seq); break
    case 'input_ack': valid = integer(value.inputSeq) && integer(value.writtenBytes) && value.writtenBytes <= TERMINAL_INPUT_BYTES; break
    case 'control': valid = integer(value.controlGeneration) && typeof value.pending === 'boolean' && (value.controller == null || record(value.controller) && uuid(value.controller.attachmentId) && typeof value.controller.name === 'string'); break
    case 'heartbeat': valid = uuid(value.nonce); break
    case 'error': valid = typeof value.code === 'string' && value.code.length < 128 && typeof value.requestType === 'string' && value.requestType.length < 128
      && ['reason', 'resource'].every(key => value[key] === undefined || typeof value[key] === 'string' && value[key].length < 128)
      && (value.inputSeq === undefined || integer(value.inputSeq) && value.inputSeq > 0)
      && (value.writtenBytes === undefined || integer(value.writtenBytes) && value.writtenBytes <= TERMINAL_INPUT_BYTES)
      && (value.outcomeUnknown === undefined || typeof value.outcomeUnknown === 'boolean'); break
  }
  return valid ? value as unknown as TerminalServerFrame : null
}

export function terminalBytes(data: string): Uint8Array {
  if (data.length > 21848 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error('invalid_terminal_input')
  const decoded = atob(data)
  if (decoded.length > TERMINAL_INPUT_BYTES || btoa(decoded) !== data) throw new Error('invalid_terminal_input')
  return Uint8Array.from(decoded, char => char.charCodeAt(0))
}

export function terminalBase64(data: Uint8Array): string {
  if (data.byteLength > TERMINAL_INPUT_BYTES) throw new Error('invalid_terminal_input')
  return btoa(String.fromCharCode(...data))
}

/** 保留最多三个未完成 UTF-8 字节，不把空解码块交给 xterm 清除字素连接状态。 */
export class TerminalUtf8 {
  private pending = new Uint8Array(0)
  write(data: Uint8Array): Uint8Array {
    const joined = new Uint8Array(this.pending.length + data.length)
    joined.set(this.pending); joined.set(data, this.pending.length)
    let start = joined.length - 1
    while (start >= 0 && joined[start]! >= 0x80 && joined[start]! <= 0xbf && joined.length - start <= 3) start--
    let end = joined.length
    if (start >= 0) {
      const first = joined[start]!, second = joined[start + 1]
      const expected = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1
      const invalid = second !== undefined && (first === 0xe0 && second < 0xa0 || first === 0xed && second >= 0xa0 || first === 0xf0 && second < 0x90 || first === 0xf4 && second >= 0x90)
      if (!invalid && joined.length - start < expected) end = start
    }
    this.pending = joined.slice(end)
    return joined.slice(0, end)
  }
  finish(): Uint8Array { const data = this.pending.length ? new TextEncoder().encode('\ufffd') : new Uint8Array(0); this.reset(); return data }
  reset(): void { this.pending = new Uint8Array(0) }
}
