import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { collapseWhitespace, compareCodePoints, migrateToolFilter, truncateCodePoints } from '@monkeyai/protocol'
import { OUTLINE_TEXT_CHARS, type HistoryDirection, type SessionEvent, type SessionHistoryPage, type SessionInfo, type SessionOutline, type SessionOutlineEntry, type StoredMessage, type StoredToolCall, type SessionStatus, type ToolStatus } from '@monkeyai/protocol'
import { writeJson } from './files.ts'
import { readJsonLines, readJsonLinesReverse } from './jsonl.ts'
import { projectEvent, finishProjection, titleFromEvents, REPLAY_VERSION, type ProjectionState, type ReplayRecord } from './session-projector.ts'
import { successfulFileChanges } from './file-changes.ts'
import { stopAllTasks } from './session-tasks.ts'
import type { SessionQueue } from '@monkeyai/protocol'

export type { StoredMessage, StoredToolCall, SessionStatus, ToolStatus }
export type StoredSession = SessionInfo
export type SessionSummary = Pick<SessionInfo, 'id' | 'projectId' | 'cwd' | 'isDefaultWorkspace' | 'title' | 'titleSource' | 'status' | 'createdAt' | 'updatedAt' | 'pinned' | 'archivedAt' | 'parent' | 'agent' | 'capabilities'>
export type EventInput = Omit<SessionEvent, 'version' | 'seq' | 'at'> & { at?: string }
export interface RecordedEvent {
  eventSeq: number
  messageId?: string
  finished: boolean
  messageOrigins?: { id: string; origin: NonNullable<StoredMessage['origin']> }[]
}

interface Checkpoint {
  schema_version: 1
  replay_version: typeof REPLAY_VERSION
  engine: 'ohmyagent'
  engine_session_id: string
  replay_generation: string
  last_event_seq: number
  replay_applied_seq: number
  events_offset: number
  replay_bytes: number
  message_count: number
}
/** 用户轮次索引：按 replay 增量扫描，只记每条用户消息的摘要和记录起始字节 */
interface OutlineIndex {
  generation: string
  /** 已扫描到的 replay 字节位置 */
  bytes: number
  entries: (Omit<SessionOutlineEntry, 'cursor'> & { start: number })[]
}
interface State extends ProjectionState {
  path: string
  checkpoint: Checkpoint
  lastSeq: number
  eventBytes: number
  replayBytes: number
  messages: number
  viewSeq: number
  lastAt: string
  lastMessageId?: string
  dirty: boolean
  outline?: OutlineIndex
}
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

/** 大纲条目：正文空白折叠后取开头一段，另计附件数 */
function outlineEntry(message: StoredMessage): Omit<SessionOutlineEntry, 'cursor'> {
  const text = collapseWhitespace(message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(' '))
  return { id: message.id, at: message.at, text: truncateCodePoints(text, OUTLINE_TEXT_CHARS), attachments: message.parts.filter((part) => part.type === 'file').length }
}
const MAX_PAGE_BYTES = 8 * 1024 * 1024

function validateId(id: string): void {
  if (!ID.test(id)) throw new Error('Invalid session id')
}
/** 顺读的起点必须落在记录边界上：前一个字节是换行 */
function isRecordBoundary(path: string, offset: number): boolean {
  const fd = openSync(path, 'r')
  try {
    const byte = Buffer.alloc(1)
    return readSync(fd, byte, 0, 1, offset - 1) === 1 && byte[0] === 10
  } finally {
    closeSync(fd)
  }
}
function syncFile(path: string): void {
  const fd = openSync(path, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function encodeLine(value: unknown): string {
  return JSON.stringify(value) + '\n'
}
/**
 * 旧版本的设计会话把设计状态存在 meta.design；设计拆成能力后，它就是点名给设计能力的负载。
 * 原样交给设计能力，它认得这些字段（canvasId、localDesignPath、designType 等）
 */
function legacyCapabilities(raw: SessionInfo & { design?: unknown }): SessionInfo['capabilities'] {
  const design = raw.design
  return design && typeof design === 'object' && !Array.isArray(design) ? { design: structuredClone(design) as Record<string, unknown> } : undefined
}

function infoFrom(raw: SessionInfo): SessionInfo {
  const preferences = raw.resourcePreferences ? structuredClone(raw.resourcePreferences) : undefined
  if (preferences) preferences.builtin_tools = migrateToolFilter(preferences.builtin_tools)
  return {
    id: raw.id,
    projectId: raw.projectId,
    cwd: raw.cwd,
    isDefaultWorkspace: raw.isDefaultWorkspace,
    title: raw.title,
    titleSource: raw.titleSource,
    // 旧 meta 没有这两个键；取消时也只是去掉键，不留 false/null
    pinned: raw.pinned ? true : undefined,
    archivedAt: raw.archivedAt || undefined,
    model: raw.model,
    expertId: raw.expertId,
    resourceRevision: raw.resourceRevision,
    resourceIds: raw.resourceIds ? [...raw.resourceIds] : undefined,
    resourcePreferences: preferences,
    resourcePreferencesRevision: raw.resourcePreferencesRevision,
    skillSelectionVersion: raw.skillSelectionVersion,
    skillSelectionNeedsReview: raw.skillSelectionNeedsReview,
    thinking: raw.thinking ? { ...raw.thinking } : null,
    mode: raw.mode,
    status: raw.status,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    context: raw.context,
    lastError: raw.lastError,
    lastErrorInTranscript: raw.lastErrorInTranscript,
    plan: raw.plan,
    files: raw.files?.map(file => ({ ...file })) ?? [],
    parent: raw.parent ? { ...raw.parent } : undefined,
    agent: raw.agent ? { ...raw.agent } : undefined,
    tasks: raw.tasks?.map(task => ({ ...task })),
    capabilities: raw.capabilities ? structuredClone(raw.capabilities) : legacyCapabilities(raw),
  }
}

const CONVERSATION_REQUESTS = new Set(['session/sendMessage', 'session/steer', 'session/switchMode', 'session/setThinking', 'session/compact', 'session/destroy', 'cancel', 'permission/respond', 'question/respond'])

/** 原始引擎消息生成 replay；meta 保存会话配置、运行状态和检查点。ACP 只在客户端出口生成。 */
export interface SessionStoreOptions {
  /** 单个会话目录损坏时的通知；列表会跳过它而不是整体失败 */
  onError?: (id: string, error: Error) => void
}

type SavedMeta = SessionInfo & Checkpoint & { view_seq?: number }
interface LoadPlan {
  id: string
  path: string
  eventPath: string
  eventSize: number
  replay: string
  saved: SavedMeta
  valid: boolean
}
/** 分块重建时每处理多少条事件让出一次事件循环 */
const REBUILD_CHUNK = 200

export class SessionStore {
  private readonly dir: string
  private readonly cache = new Map<string, State>()
  private readonly queues = new Map<string, SessionQueue>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  /** 正在后台分块重建投影的会话 */
  private readonly preparing = new Map<string, Promise<void>>()
  private readonly onError: (id: string, error: Error) => void

  constructor(profileDir: string, options: SessionStoreOptions = {}) {
    this.dir = join(profileDir, 'runtime', 'sessions')
    this.onError = options.onError ?? (() => {})
    mkdirSync(this.dir, { recursive: true })
  }

  private path(id: string): string {
    validateId(id)
    return join(this.dir, id)
  }
  private newState(path: string, info: SessionInfo): State {
    return {
      path,
      info: infoFrom(info),
      pending: null,
      lastSeq: 0,
      eventBytes: 0,
      replayBytes: 0,
      messages: 0,
      viewSeq: 0,
      lastAt: info.createdAt,
      dirty: true,
      checkpoint: {
        schema_version: 1,
        replay_version: REPLAY_VERSION,
        engine: 'ohmyagent',
        engine_session_id: info.id,
        replay_generation: randomUUID(),
        last_event_seq: 0,
        replay_applied_seq: 0,
        events_offset: 0,
        replay_bytes: 0,
        message_count: 0,
      },
    }
  }

  private createState(info: SessionInfo): State {
    const destination = this.path(info.id)
    if (existsSync(destination)) throw new Error('Session already exists')
    const path = join(this.dir, `.${info.id}.${randomUUID()}.tmp`)
    mkdirSync(path)
    try {
      writeFileSync(join(path, 'events.jsonl'), '', { mode: 0o600 })
      writeFileSync(join(path, 'replay.jsonl'), '', { mode: 0o600 })
      const state = this.newState(path, info)
      this.persist(state)
      renameSync(path, destination)
      state.path = destination
      return state
    } finally {
      rmSync(path, { recursive: true, force: true })
    }
  }

  create(info: SessionInfo): SessionInfo {
    const state = this.createState(info)
    this.cache.set(info.id, state)
    return state.info
  }

  get(id: string): SessionInfo | null {
    return this.state(id)?.info ?? null
  }
  hasPending(id: string): boolean {
    return Boolean(this.state(id)?.pending)
  }
  activeMessage(id: string): StoredMessage | undefined {
    return this.state(id)?.pending?.messages.at(-1)
  }
  userMessage(id: string): StoredMessage | undefined {
    return this.state(id)?.pending?.messages.filter(message => message.role === 'user').at(-1)
  }

  /** 独立加载队列，历史与列表不读取它的正文；首次加载是本次 runtime 的恢复边界。 */
  queue(id: string): SessionQueue {
    if (!this.get(id)) throw new Error('Session not found')
    const cached = this.queues.get(id)
    if (cached) return structuredClone(cached)
    const path = join(this.path(id), 'queue.json')
    let queue: SessionQueue = { paused: false, messages: [] }
    if (existsSync(path)) {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as SessionQueue
      if (!raw || typeof raw.paused !== 'boolean' || !Array.isArray(raw.messages) ||
        raw.messages.some(message => !message || typeof message.id !== 'string' || !ID.test(message.id) || typeof message.text !== 'string' || !Array.isArray(message.attachments) ||
          message.attachments.some(file => !file || typeof file.name !== 'string' || typeof file.isImage !== 'boolean' || typeof file.path !== 'string' || !/^\.monkeyai\/uploads\/attachment-[A-Za-z0-9_-]+\/[^\s/\\]+$/u.test(file.path) || file.path.endsWith('/..')) ||
          message.steer !== undefined && (!message.steer || !['pending', 'unconfirmed'].includes(message.steer.state) || !Number.isSafeInteger(message.steer.order) || message.steer.order < 0)) ||
        new Set(raw.messages.map(message => message.id)).size !== raw.messages.length ||
        raw.dispatchingId !== undefined && !raw.messages.some(message => message.id === raw.dispatchingId)) throw new Error('待发送列表文件已损坏')
      queue = raw
      if (!queue.paused && queue.messages.length || queue.messages.some(message => message.steer?.state === 'pending')) {
        queue = { ...queue, paused: true, messages: queue.messages.map(message => message.steer ? { ...message, steer: { ...message.steer, state: 'unconfirmed' } } : message) }
        return this.setQueue(id, queue)
      }
    }
    this.queues.set(id, structuredClone(queue))
    return structuredClone(queue)
  }

  setQueue(id: string, queue: SessionQueue): SessionQueue {
    const state = this.state(id)
    if (!state) throw new Error('Session not found')
    const next = structuredClone(queue)
    const path = join(state.path, 'queue.json')
    // 序号先预留；发布队列文件之后不再执行可能失败的 meta 写入，避免调用方回收已提交附件。
    state.viewSeq++
    state.dirty = true
    this.flush(id)
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify(next) + '\n', { mode: 0o600 })
      syncFile(temporary)
      renameSync(temporary, path)
    } finally { rmSync(temporary, { force: true }) }
    this.queues.set(id, next)
    return structuredClone(next)
  }
  sequence(id: string): number {
    return this.state(id)?.viewSeq ?? 0
  }
  pendingTool(id: string, toolId: string): StoredToolCall | undefined {
    return this.state(id)?.pending?.toolCalls[toolId]
  }

  generatedTitle(id: string): Pick<SessionInfo, 'title' | 'titleSource'> | undefined {
    const state = this.state(id)
    if (!state) return undefined
    return titleFromEvents(state.info, (function* () {
      for (const row of readJsonLinesReverse<SessionEvent>(join(state.path, 'events.jsonl'), state.eventBytes)) yield row.value
    })())
  }

  /** 按需读取某次工具调用的完整记录：先看当前轮次，再倒读 replay。 */
  toolCall(id: string, toolCallId: string): StoredToolCall | undefined {
    const state = this.state(id)
    if (!state) return undefined
    const pending = state.pending?.toolCalls[toolCallId]
    if (pending) return pending
    for (const row of readJsonLinesReverse<ReplayRecord>(join(state.path, 'replay.jsonl'), state.replayBytes)) {
      const tool = row.value.toolCalls[toolCallId]
      if (tool) return tool
    }
    return undefined
  }

  /** 预览只能引用本会话实际成功修改过的文件；历史修改内容按需读一条 replay。 */
  fileTool(id: string, path: string, toolCallId?: string, messageId?: string): StoredToolCall {
    const state = this.state(id)
    const file = state?.info.files?.find(file => file.path === path)
    if (!state || !file) throw new Error('File is not part of this session')
    const wanted = toolCallId ?? file.toolCallId
    const pending = state.pending?.toolCalls[wanted]
    const matches = (tool: StoredToolCall) => successfulFileChanges(tool, state.info.cwd, '').some(change => change.path === path)
    if (pending && (!messageId || state.pending?.messages.some(message => message.id === messageId && message.files?.some(file => file.path === path && file.toolCallId === wanted))) && matches(pending)) return pending
    for (const row of readJsonLinesReverse<ReplayRecord>(join(state.path, 'replay.jsonl'), state.replayBytes)) {
      if (messageId && row.value.message.id !== messageId) continue
      const tool = row.value.toolCalls[wanted]
      if (tool && matches(tool)) return tool
    }
    throw new Error('File change not found')
  }

  /** 读取会话目录并校验检查点，给同步和分块两种加载方式共用；目录不存在时为 null */
  private plan(id: string): LoadPlan | null {
    const path = this.path(id)
    if (!existsSync(path)) return null
    const eventPath = join(path, 'events.jsonl')
    if (!existsSync(eventPath)) throw new Error('Session event log is missing')
    let saved: SavedMeta
    try {
      saved = JSON.parse(readFileSync(join(path, 'meta.json'), 'utf8'))
    } catch (error) {
      throw new Error('Session metadata is missing or invalid', { cause: error })
    }
    if (saved?.id !== id || typeof saved.cwd !== 'string' || typeof saved.createdAt !== 'string') throw new Error('Invalid session metadata')
    const replay = join(path, 'replay.jsonl')
    const eventSize = statSync(eventPath).size
    const valid =
      saved?.schema_version === 1 &&
      saved.replay_version === REPLAY_VERSION &&
      saved.id === id &&
      typeof saved.replay_generation === 'string' &&
      Number.isSafeInteger(saved.events_offset) &&
      saved.events_offset >= 0 &&
      saved.events_offset <= eventSize &&
      Number.isSafeInteger(saved.replay_bytes) &&
      saved.replay_bytes >= 0 &&
      existsSync(replay) &&
      statSync(replay).size >= saved.replay_bytes &&
      Number.isSafeInteger(saved.replay_applied_seq) &&
      saved.replay_applied_seq >= 0 &&
      Number.isSafeInteger(saved.message_count) &&
      saved.message_count >= 0
    return { id, path, eventPath, eventSize, replay, saved, valid }
  }

  private state(id: string): State | null {
    const cached = this.cache.get(id)
    if (cached) return cached
    const plan = this.plan(id)
    if (!plan) return null
    // 同步驱动：一口气跑完，不让出事件循环
    const steps = this.load(plan, 0)
    let step = steps.next()
    while (!step.done) step = steps.next()
    return step.value
  }

  /**
   * 打开会话前调用：投影需要整体重建（replay 版本升级、文件缺失或截短）的大会话按批处理事件，
   * 每批之后让出事件循环，其它会话的请求不会被卡住。检查点有效或已缓存时立即返回；
   * 让出期间若同步路径已加载了同一会话，以它为准并丢弃这次的结果。
   */
  async prepare(id: string): Promise<void> {
    if (this.cache.has(id)) return
    const inflight = this.preparing.get(id)
    if (inflight) return inflight
    const plan = this.plan(id)
    if (!plan || plan.valid) return
    const task = (async () => {
      const steps = this.load(plan, REBUILD_CHUNK)
      for (;;) {
        const step = steps.next()
        if (step.done) return
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    })().finally(() => {
      this.preparing.delete(id)
    })
    this.preparing.set(id, task)
    return task
  }

  /** 从检查点或从头重放事件日志；chunk 大于 0 时每处理这么多条事件 yield 一次 */
  private *load(plan: LoadPlan, chunk: number): Generator<void, State> {
    const { id, path, eventPath, eventSize, replay, saved, valid } = plan
    let state: State
    const rebuild = !valid
    if (valid) {
      state = this.newState(path, saved)
      state.dirty = false
      state.checkpoint = {
        schema_version: 1,
        replay_version: REPLAY_VERSION,
        engine: 'ohmyagent',
        engine_session_id: id,
        replay_generation: saved.replay_generation,
        last_event_seq: saved.last_event_seq,
        replay_applied_seq: saved.replay_applied_seq,
        events_offset: saved.events_offset,
        replay_bytes: saved.replay_bytes,
        message_count: saved.message_count,
      }
      state.lastSeq = saved.replay_applied_seq
      state.eventBytes = saved.events_offset
      state.replayBytes = saved.replay_bytes
      state.messages = saved.message_count
      // replay 写入完成、meta 尚未更新时发生崩溃：截掉未提交投影，再按事件重做。
      if (statSync(replay).size > saved.replay_bytes) {
        truncateSync(replay, saved.replay_bytes)
        state.dirty = true
      }
    } else {
      // 子会话整个生命周期都在一轮里（父会话收尾时才结束），重放时先按运行中累积，别把每条事件当成独立的一轮
      state = this.newState(path, { ...saved, files: [], status: saved.parent ? 'running' : 'created', updatedAt: saved.createdAt })
    }
    state.viewSeq = saved.view_seq ?? 0
    const rebuiltPath = rebuild ? join(path, `replay.${randomUUID()}.tmp`) : replay
    if (rebuild) writeFileSync(rebuiltPath, '', { mode: 0o600 })
    try {
      let completeBytes = state.eventBytes
      let processed = 0
      for (const line of readJsonLines<SessionEvent>(eventPath, state.eventBytes)) {
        const event = line.value
        if (event.version !== 1 || event.seq !== state.lastSeq + 1 || typeof event.at !== 'string' || event.message?.jsonrpc !== '2.0')
          throw new Error(`Invalid session event sequence at ${line.start}`)
        state.lastSeq = event.seq
        state.eventBytes = line.end
        this.project(state, event, rebuiltPath)
        completeBytes = line.end
        if (chunk && ++processed % chunk === 0) yield
      }
      // 让出期间同步路径可能已经加载并缓存了这个会话：以它为准，这次的重建结果作废
      const existing = this.cache.get(id)
      if (existing) return existing
      // 最后一条没有换行的事件尚未提交。中间的损坏记录会报错，不会跳过。
      if (completeBytes !== eventSize) {
        truncateSync(eventPath, completeBytes)
        state.dirty = true
      }
      if (rebuild) {
        syncFile(rebuiltPath)
        renameSync(rebuiltPath, replay)
      }
      this.cache.set(id, state)
      // 从磁盘装入意味着引擎里的进程和子代理都不在了（引擎随运行时退出，会话关闭时销毁）
      if (stopAllTasks(state.info, Date.parse(state.lastAt) || Date.now())) {
        state.viewSeq++
        state.dirty = true
      }
      if (state.pending || state.info.status === 'running') {
        // 子会话由父会话收尾，没有自己的 turn/stopped 事件：重建时以 meta 里的终态为准
        const settledChild = state.info.parent && saved.last_event_seq === state.lastSeq && (saved.status === 'idle' || saved.status === 'error') ? saved.status : undefined
        state.info.status = settledChild ?? (saved.last_event_seq === state.lastSeq && saved.status === 'error' ? 'error' : 'interrupted')
        if (state.info.status === 'error') state.info.lastError = saved.lastError
        this.appendReplay(state, finishProjection(state, state.lastSeq, state.lastAt), replay)
        this.checkpoint(state)
        state.viewSeq++
        state.dirty = true
      }
      this.persist(state)
      return state
    } catch (error) {
      if (this.cache.get(id) === state) this.cache.delete(id)
      throw error
    } finally {
      if (rebuild) rmSync(rebuiltPath, { force: true })
    }
  }

  private project(state: State, event: SessionEvent, replayPath: string): ReplayRecord[] {
    state.dirty = true
    const records = projectEvent(state, event)
    state.lastAt = event.at
    state.lastMessageId = state.pending?.messages.at(-1)?.id ?? records.at(-1)?.message.id
    state.viewSeq++
    this.appendReplay(state, records, replayPath)
    this.checkpoint(state)
    return records
  }

  private appendReplay(state: State, records: ReplayRecord[], replayPath: string): void {
    for (const record of records) {
      const line = encodeLine(record)
      appendFileSync(replayPath, line, { mode: 0o600 })
      state.replayBytes += Buffer.byteLength(line)
      state.messages++
    }
  }

  private checkpoint(state: State): void {
    state.checkpoint.last_event_seq = state.lastSeq
    if (!state.pending)
      Object.assign(state.checkpoint, { replay_applied_seq: state.lastSeq, events_offset: state.eventBytes, replay_bytes: state.replayBytes, message_count: state.messages })
  }

  record(id: string, input: EventInput): RecordedEvent {
    const state = this.state(id)
    if (!state) throw new Error('Session not found')
    const method = input.message.method ?? input.requestMethod
    if (input.message.jsonrpc !== '2.0' || !method || method.startsWith('_monkeyai/') || method === 'session/update' || method === 'session/prompt')
      throw new Error('Only original engine messages may be recorded')
    if ((input.direction === 'out' || !input.message.method) && !CONVERSATION_REQUESTS.has(method)) throw new Error('Configuration requests are not session history')
    const event: SessionEvent = {
      version: 1,
      seq: state.lastSeq + 1,
      at: input.at ?? new Date().toISOString(),
      direction: input.direction,
      message: input.message,
      ...(input.requestMethod ? { requestMethod: input.requestMethod } : {}),
      ...(input.queueMessageId ? { queueMessageId: input.queueMessageId } : {}),
    }
    const line = encodeLine(event)
    appendFileSync(join(state.path, 'events.jsonl'), line, { mode: 0o600 })
    state.lastSeq = event.seq
    state.eventBytes += Buffer.byteLength(line)
    const waitingSteers = state.pending?.messages.filter(message => message.origin?.type === 'steer' && message.origin.state === 'received') ?? []
    const records = this.project(state, event, join(state.path, 'replay.jsonl'))
    const messageOrigins = waitingSteers.flatMap(message => message.origin?.type === 'steer' && message.origin.state !== 'received' ? [{ id: message.id, origin: message.origin }] : [])
    if (!state.pending || input.direction === 'out') this.flush(id)
    else if (!this.timers.has(id))
      this.timers.set(
        id,
        setTimeout(() => {
          this.timers.delete(id)
          this.flush(id)
        }, 300),
      )
    return { eventSeq: state.viewSeq, messageId: state.lastMessageId, finished: records.length > 0 && !state.pending, ...(messageOrigins.length ? { messageOrigins } : {}) }
  }

  /** 本地配置或异常退出只改 meta/投影，不伪造引擎事件。 */
  setState(id: string, patch: Partial<SessionInfo>, finish = false): number {
    const state = this.state(id)
    if (!state) throw new Error('Session not found')
    Object.assign(state.info, patch)
    state.dirty = true
    if (patch.status === 'running') {
      delete state.info.lastError
      delete state.info.lastErrorInTranscript
    }
    if (finish) this.appendReplay(state, finishProjection(state, state.lastSeq, state.lastAt), join(state.path, 'replay.jsonl'))
    this.checkpoint(state)
    state.viewSeq++
    this.flush(id)
    return state.viewSeq
  }

  private persist(state: State): void {
    if (!state.dirty) return
    syncFile(join(state.path, 'events.jsonl'))
    syncFile(join(state.path, 'replay.jsonl'))
    writeJson(join(state.path, 'meta.json'), { ...state.info, ...state.checkpoint, view_seq: state.viewSeq })
    syncFile(join(state.path, 'meta.json'))
    state.dirty = false
  }
  flush(id: string): void {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    const state = this.cache.get(id)
    if (state) this.persist(state)
  }
  flushAll(): void {
    for (const id of this.cache.keys()) this.flush(id)
  }
  release(id: string): void {
    this.flush(id)
    this.cache.delete(id)
    this.queues.delete(id)
  }

  /**
   * 读一页历史。游标是 replay 里的记录边界（字节位置）：older 从边界往回读，newer 从边界往后读。
   * 不带游标的 older 就是最新页；newer 读到文件尾也算到最新。到最新的页带上进行中的轮次，newerCursor 为 null。
   * append 已可读；刷盘由写入方的定时检查点和轮次结束负责，浏览历史不强制 fsync。
   * 游标只定位已完成的 replay，追加新轮次不会移动旧游标。
   */
  page(id: string, options: { limit?: number; cursor?: string; direction?: HistoryDirection } = {}): SessionHistoryPage {
    const state = this.state(id)
    if (!state) throw new Error('Session not found')
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 2), 200)
    if (!Number.isFinite(limit)) throw new Error('Invalid history limit')
    const direction = options.direction ?? 'older'
    if (direction !== 'older' && direction !== 'newer') throw new Error('Invalid history direction')
    const generation = state.checkpoint.replay_generation
    const encode = (offset: number) => Buffer.from(JSON.stringify({ session: id, generation, offset })).toString('base64url')
    let boundary = state.replayBytes
    if (options.cursor) {
      let cursor: { session: string; generation: string; offset: number }
      try {
        cursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'))
      } catch {
        throw new Error('Invalid history cursor')
      }
      if (cursor.session !== id || cursor.generation !== generation || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > state.replayBytes)
        throw new Error('Invalid or expired history cursor')
      boundary = cursor.offset
    }
    const replay = join(state.path, 'replay.jsonl')
    const messages: StoredMessage[] = []
    const tools: Record<string, StoredToolCall> = {}
    const includePending = () => {
      for (const m of state.pending?.messages ?? []) messages.push({ ...m, ...(m.origin ? { origin: { ...m.origin } } : {}), parts: m.parts.map((part) => ({ ...part })) })
      for (const [key, tool] of Object.entries(state.pending?.toolCalls ?? {})) tools[key] = { ...tool }
    }
    const result = (olderCursor: string | null, newerCursor: string | null): SessionHistoryPage => ({ session: infoFrom(state.info), eventSeq: state.viewSeq, messages, toolCalls: tools, olderCursor, newerCursor })

    if (direction === 'older') {
      const latest = !options.cursor
      if (latest) includePending()
      let bytes = Buffer.byteLength(JSON.stringify([messages, tools]))
      let offset = boundary
      const rows = readJsonLinesReverse<ReplayRecord>(replay, offset, {
        maxBytes: Math.max(0, MAX_PAGE_BYTES - bytes),
        // 单条超大消息仍须可读取，否则游标会永远停在这一条。
        allowOversizedFirst: messages.length === 0,
      })
      try {
        while (messages.length < limit && (messages.length === 0 || bytes < MAX_PAGE_BYTES)) {
          const next = rows.next()
          if (next.done) break
          const line = next.value
          if (messages.length && bytes + line.end - line.start > MAX_PAGE_BYTES) break
          if (line.value.version !== REPLAY_VERSION) throw new Error('Invalid replay version')
          messages.unshift(line.value.message)
          for (const [key, tool] of Object.entries(line.value.toolCalls)) tools[key] ??= tool
          bytes += line.end - line.start
          offset = line.start
        }
      } finally {
        rows.return(undefined)
      }
      return result(offset > 0 ? encode(offset) : null, latest ? null : encode(boundary))
    }

    if (boundary > 0 && boundary < state.replayBytes && !isRecordBoundary(replay, boundary)) throw new Error('History cursor is not a record boundary')
    let offset = boundary
    let bytes = 0
    if (boundary < state.replayBytes) {
      const rows = readJsonLines<ReplayRecord>(replay, boundary)
      try {
        while (messages.length < limit) {
          const next = rows.next()
          if (next.done) break
          const line = next.value
          if (line.end > state.replayBytes) break
          if (messages.length && bytes + line.end - line.start > MAX_PAGE_BYTES) break
          if (line.value.version !== REPLAY_VERSION) throw new Error('Invalid replay version')
          messages.push(line.value.message)
          for (const [key, tool] of Object.entries(line.value.toolCalls)) tools[key] ??= tool
          bytes += line.end - line.start
          offset = line.end
        }
      } finally {
        rows.return(offset)
      }
    }
    const latest = offset >= state.replayBytes
    if (latest) includePending()
    return result(boundary > 0 ? encode(boundary) : null, latest ? null : encode(offset))
  }

  /**
   * 整个会话的用户轮次。索引按 replay 增量维护：只扫描上次之后追加的记录，投影重建（generation 变化）后重新扫描。
   * 每一轮的游标是它自己用户消息的记录起点：从它往后读得到这一轮及其后续，往前读得到之前的内容。
   * 进行中的轮次还在 pending 里，没有游标，追加在末尾。
   */
  outline(id: string): SessionOutline {
    const state = this.state(id)
    if (!state) throw new Error('Session not found')
    const generation = state.checkpoint.replay_generation
    let index = state.outline
    if (!index || index.generation !== generation || index.bytes > state.replayBytes) index = state.outline = { generation, bytes: 0, entries: [] }
    if (index.bytes < state.replayBytes) {
      for (const line of readJsonLines<ReplayRecord>(join(state.path, 'replay.jsonl'), index.bytes)) {
        if (line.end > state.replayBytes) break
        if (line.value.version !== REPLAY_VERSION) throw new Error('Invalid replay version')
        if (line.value.message.role === 'user') index.entries.push({ ...outlineEntry(line.value.message), start: line.start })
        index.bytes = line.end
      }
    }
    const cursor = (offset: number) => Buffer.from(JSON.stringify({ session: id, generation, offset })).toString('base64url')
    const entries: SessionOutlineEntry[] = index.entries.map(({ start, ...entry }) => ({ ...entry, cursor: cursor(start) }))
    for (const message of state.pending?.messages ?? []) if (message.role === 'user') entries.push({ ...outlineEntry(message), cursor: null })
    return { eventSeq: state.viewSeq, entries }
  }

  /** 一个会话的 meta 损坏只影响它自己：能从事件日志重建就重建，否则跳过并上报。 */
  private summary(id: string): SessionSummary | null {
    const cached = this.cache.get(id)
    let info = cached?.info
    if (!info) {
      let saved: SessionInfo | undefined
      try {
        saved = JSON.parse(readFileSync(join(this.dir, id, 'meta.json'), 'utf8')) as SessionInfo
      } catch {}
      if (saved && typeof saved === 'object' && saved.id === id && typeof saved.cwd === 'string' && typeof saved.status === 'string' && typeof saved.updatedAt === 'string') info = saved
      else {
        try {
          info = this.get(id) ?? undefined
        } catch (error) {
          this.onError(id, error as Error)
          return null
        }
      }
    }
    if (!info) {
      this.onError(id, new Error('Session metadata is missing'))
      return null
    }
    return {
      id,
      cwd: info.cwd,
      isDefaultWorkspace: info.isDefaultWorkspace,
      projectId: info.projectId,
      title: info.title,
      ...(info.titleSource ? { titleSource: info.titleSource } : {}),
      status: !cached && info.status === 'running' ? ('interrupted' as const) : info.status,
      createdAt: info.createdAt,
      updatedAt: info.updatedAt,
      ...(info.pinned ? { pinned: true } : {}),
      ...(info.archivedAt ? { archivedAt: info.archivedAt } : {}),
      ...(info.parent ? { parent: { ...info.parent } } : {}),
      ...(info.agent ? { agent: { ...info.agent } } : {}),
      ...(info.capabilities ? { capabilities: structuredClone(info.capabilities) } : {}),
    }
  }

  list(): SessionSummary[] {
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ID.test(entry.name))
      .flatMap((entry) => this.summary(entry.name) ?? [])
      // 置顶的在前，其余按最近活动；归档的不过滤，客户端自己分区
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || compareCodePoints(b.updatedAt, a.updatedAt))
  }

  delete(id: string): void {
    this.release(id)
    this.queues.delete(id)
    rmSync(this.path(id), { recursive: true, force: true })
  }
}
