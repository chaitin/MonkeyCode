/**
 * [INPUT]: 依赖能力会话生命周期消息与 runtime 的会话查询接口。
 * [OUTPUT]: 提供 DesignSessions、设计上下文类型、实时输入选区及一次性会话归属映射。
 * [POS]: 设计能力的会话引用缓存；输入选区每次读取 runtime 的当前消息投影，其他缺失上下文按需查询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { RequestError } from '@agentclientprotocol/sdk'
import type { CapabilitySessionRequest, CanvasSelection, DesignResourceRef, DesignTaskSelection } from '@monkeyai/protocol'

// 设计会话的上下文：工作目录与创建时的负载由 runtime 保存（session/new 的 _meta.capabilities.design，creating 时补上画布），
// 风格选择这类之后会变的状态写在画布目录的 design-context.json。生命周期请求带来的会话直接记下；
// 进程重启后才第一次见到的会话（引擎带着会话头来调工具、界面打开旧会话）向 runtime 要一次 session/workspace。

/** capabilities.design 的内容。旧版本的设计会话把整份 DesignTaskState 迁过来，多出的字段不用 */
export interface DesignPayload extends Partial<DesignTaskSelection> {
  /** 画布身份；creating 时生成 */
  canvasId?: string
  /** 工作区内的画布目录，.monkeyai/design/<canvasId> */
  localDesignPath?: string
  /** 旧会话迁来的风格选择；新会话的在 design-context.json */
  styleDecision?: 'selected' | 'skipped'
  styleRef?: DesignResourceRef | null
  profile?: string
}

export interface DesignContext {
  sessionId: string
  cwd: string
  payload: DesignPayload
  /** 第一次见到会话时它的模型 */
  model?: string
  /** 会话模型能否看图（生命周期请求带来；没收到过时不知道） */
  supportsImages?: boolean
}

export type LayerProgress = (progress: { stage: 'identifying' | 'generating' | 'compositing'; current?: number; total?: number }) => void

export type SessionLookup = (sessionId: string) => Promise<{ cwd: string; model?: string; supportsImages?: boolean; capabilities?: Record<string, Record<string, unknown>>; inputSelection?: CanvasSelection }>

const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

export class DesignSessions {
  private readonly lookup: SessionLookup
  private readonly known = new Map<string, DesignContext>()
  /** 一次性会话（分层 Agent）→ 它服务的设计会话，以及把进度交给谁 */
  private readonly delegates = new Map<string, { parent: string; progress?: LayerProgress }>()

  constructor(lookup: SessionLookup) {
    this.lookup = lookup
  }

  /** 生命周期请求：记下或忘掉会话 */
  remember(request: CapabilitySessionRequest): void {
    if (request.phase === 'released') { this.forget(request.sessionId); return }
    const previous = this.known.get(request.sessionId)
    this.known.set(request.sessionId, {
      sessionId: request.sessionId,
      cwd: request.cwd,
      payload: (request.payload ?? previous?.payload ?? {}) as DesignPayload,
      ...(previous?.model ? { model: previous.model } : {}),
      supportsImages: request.model.supportsImages,
    })
  }

  /** creating 之后负载里多了画布：之后的请求按新负载 */
  created(sessionId: string, cwd: string, payload: DesignPayload, supportsImages?: boolean): void {
    this.known.set(sessionId, { sessionId, cwd, payload, ...(supportsImages !== undefined ? { supportsImages } : {}) })
  }

  forget(sessionId: string): void {
    this.known.delete(sessionId)
    this.delegates.delete(sessionId)
  }

  async context(sessionId: string): Promise<DesignContext> {
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw RequestError.invalidParams({ reason: 'invalid_session_id' })
    const delegate = this.delegates.get(sessionId)
    if (delegate) return this.context(delegate.parent)
    const known = this.known.get(sessionId)
    if (known) return known
    const found = await this.lookup(sessionId)
    const payload = found.capabilities?.design as DesignPayload | undefined
    if (!payload) throw RequestError.invalidParams({ reason: 'not_a_design_session' })
    const context: DesignContext = { sessionId, cwd: found.cwd, payload, ...(found.model ? { model: found.model } : {}), ...(found.supportsImages !== undefined ? { supportsImages: found.supportsImages } : {}) }
    this.known.set(sessionId, context)
    return context
  }

  /** 会话当前的模型能不能看图；本进程还没从生命周期请求里得知时问 runtime（老 runtime 不给这个字段时为 undefined） */
  async supportsImages(sessionId: string): Promise<boolean | undefined> {
    const owner = this.owner(sessionId)
    const known = this.known.get(owner)?.supportsImages
    if (known !== undefined) return known
    return (await this.lookup(owner)).supportsImages
  }

  /** 会话当前的模型（用户可能中途换过），每次都问 runtime */
  async model(sessionId: string): Promise<string | undefined> {
    return (await this.lookup(this.owner(sessionId))).model
  }

  /** 当前轮次已消费的引用归 runtime；不缓存，重启和插话都读取同一来源，查询失败不回退界面选区。 */
  async inputSelection(sessionId: string): Promise<CanvasSelection | undefined> {
    return (await this.lookup(this.owner(sessionId))).inputSelection
  }

  /** 分层 Agent 的一次性会话：工具调用按主会话的画布处理，进度交给发起分层的那次界面调用 */
  delegate(runOnceId: string, parent: string, progress?: LayerProgress): () => void {
    this.delegates.set(runOnceId, { parent, ...(progress ? { progress } : {}) })
    return () => { if (this.delegates.get(runOnceId)?.parent === parent) this.delegates.delete(runOnceId) }
  }

  progress(sessionId: string): LayerProgress | undefined {
    return this.delegates.get(sessionId)?.progress
  }

  /** 引擎调工具时用的会话：一次性会话换成它服务的设计会话 */
  owner(sessionId: string): string {
    return this.delegates.get(sessionId)?.parent ?? sessionId
  }
}
