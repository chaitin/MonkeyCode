import type { PromptResponse } from '@agentclientprotocol/sdk'
import type { AgentConnector, ResourceIssue, ResourceSnapshot } from '@monkeyai/protocol'
import type { EngineResourceConfig, EngineSession } from '../engines/types.ts'
import type { CompiledExpert } from '../sync/resource-library.ts'
import type { StoredSession, RecordedEvent } from '../store/sessions.ts'

// 内存中的会话：磁盘上的 StoredSession 加上运行期状态。
// phase 是"会话现在处于什么阶段"的唯一真相；stored.status 是持久化的轮次状态，重启后仍在。

/**
 * created    在内存里但引擎中没有实例（从磁盘恢复、引擎退出或销毁之后）
 * activating 正在引擎里创建或恢复实例
 * ready      引擎实例就绪，没有进行中的轮次
 * running    有轮次在进行
 * closing    正在关闭，之后从内存移除
 */
export type SessionPhase = 'created' | 'activating' | 'ready' | 'running' | 'closing'

const TRANSITIONS: Record<SessionPhase, readonly SessionPhase[]> = {
  created: ['activating', 'ready', 'closing'],
  activating: ['ready', 'created', 'closing'],
  ready: ['running', 'activating', 'created', 'closing'],
  running: ['ready', 'created', 'closing'],
  closing: [],
}

export interface ActiveTurn {
  resolve: (r: PromptResponse) => void
  reject: (e: Error) => void
  preparing?: AbortController
}

export interface LiveSession {
  stored: StoredSession
  phase: SessionPhase
  streamed: string
  lastEvent: RecordedEvent | null
  /** 调用偏好待应用；切换失败时保留，下一次 prompt 前重试。 */
  modelConfigStale?: boolean
  configuring?: Promise<void> | null
  activating?: Promise<EngineSession>
  turn: ActiveTurn | null
  /** 资源协调器维护的字段（SessionResources） */
  resourceExpert?: CompiledExpert
  connectors?: AgentConnector[]
  connectorIssues?: ResourceIssue[]
  connectorError?: string
  resourceSignature?: string
  resourceSnapshot?: ResourceSnapshot
  resourceError?: string
  resourceTask?: Promise<void>
  resourcePending?: EngineResourceConfig
  resourceWanted?: boolean
  resourceInstance?: number
}

export function newLiveSession(stored: StoredSession, phase: SessionPhase = 'created'): LiveSession {
  return { stored, phase, streamed: '', lastEvent: null, turn: null }
}

/** 引擎里是否有活动实例 */
export function isActive(s: LiveSession): boolean {
  return s.phase === 'ready' || s.phase === 'running'
}

/** 阶段转换的唯一入口；非法转换直接抛错，暴露状态机的漏洞而不是静默继续 */
export function setPhase(s: LiveSession, next: SessionPhase): void {
  if (s.phase === next) return
  if (!TRANSITIONS[s.phase].includes(next)) throw new Error(`session ${s.stored.id}: illegal phase transition ${s.phase} -> ${next}`)
  s.phase = next
}
