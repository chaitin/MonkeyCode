import type { AgentContext, PromptResponse } from '@agentclientprotocol/sdk'
import type { AgentConnector, ResourceIssue, ResourceSnapshot, SessionUpdatePosition } from '@monkeyai/protocol'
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
}

export interface MessageSubmission {
  id?: string
  messageId?: string
  abort: AbortController
  submitted: boolean
  preparing?: boolean
  automatic?: boolean
  steer?: boolean
}

export interface QueueEdit {
  owner?: AgentContext
  editId?: string
  saving: boolean
  /** 输入准备期间收到停止，保存后只入队，不开始新一轮。 */
  cancelled?: boolean
}

export interface LiveSession {
  /** Image capability of the model actually applied to this engine instance. */
  browserSupportsImages?: boolean
  stored: StoredSession
  phase: SessionPhase
  streamed: string
  /** 本轮已经作为 ErrorPart 发进转录的错误；turn/stopped 常用同一个字符串再报一次，据此判重 */
  errorReason?: string
  lastEvent: RecordedEvent | null
  lastUpdate?: SessionUpdatePosition
  /** 调用偏好待应用；切换失败时保留，下一次 prompt 前重试。 */
  modelConfigStale?: boolean
  configuring?: Promise<void> | null
  /** 最近一次压缩事件的结果，手动压缩请求返回时读取 */
  compaction?: { skipped: boolean; tokensSaved?: number } | null
  activating?: Promise<EngineSession>
  turn: ActiveTurn | null
  submission?: MessageSubmission
  /** 用户点了插入本轮但引擎已收尾的那条队列消息：队列暂停着也要在本轮结束后单发它 */
  lateSteer?: string
  cancelling?: Promise<void>
  queueEdits?: Map<string, QueueEdit>
  announcedUserId?: string
  /** 工作目录此刻不可用（多半是项目文件夹在应用之外被改名或删掉了）。读历史不受影响，但不能再开新一轮。 */
  workspaceError?: string
  /** 资源协调器维护的字段（SessionResources） */
  resourceExpert?: CompiledExpert
  connectors?: AgentConnector[]
  connectorIssues?: ResourceIssue[]
  connectorError?: string
  resourceSignature?: string
  resourceSnapshot?: ResourceSnapshot
  resourceError?: string
  skillPreparationError?: string
  /** 最近一次因目录确认删除而自动移出选择的技能，随会话资源状态通知给界面 */
  removedSkills?: { notice: string; at: number; skills: { id: string; name: string | null }[] }
  resourceTask?: Promise<void>
  resourcePending?: EngineResourceConfig
  /** resourcePending 是按哪一版会话选择与资源目录算出来的；对不上就不能再原样重试 */
  resourcePendingStamp?: { preferences: number; catalog: number; host?: number }
  /** 本实例发出过的最大 resource_config revision：内容不同的两次请求不能共用一个 revision */
  resourceAttempt?: number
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

/**
 * 测试里非法转换要抛错，才能抓到状态机的漏洞；生产里只记一条日志并按目标阶段继续，
 * 不让一个转换表的疏漏放大成整个运行时崩溃。MONKEYAI_STRICT_PHASES=1/0 可强制指定。
 */
export function strictPhases(): boolean {
  const override = process.env.MONKEYAI_STRICT_PHASES
  if (override !== undefined) return override === '1'
  return process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)
}

/** 阶段转换的唯一入口 */
export function setPhase(s: LiveSession, next: SessionPhase, log: (line: string) => void = (line) => console.warn(line)): void {
  if (s.phase === next) return
  if (!TRANSITIONS[s.phase].includes(next)) {
    const message = `session ${s.stored.id}: illegal phase transition ${s.phase} -> ${next}`
    if (strictPhases()) throw new Error(message)
    log(message)
  }
  s.phase = next
}
