/**
 * [INPUT]: 依赖引擎版本化目标协议。
 * [OUTPUT]: 新目标默认预算与恢复系统默认值语义、会话目标快照和控制请求；快照字段保留引擎原名。 提供不含目标正文的 SessionGoalSummary。
 * [POS]: 客户端与执行设备共用的 Goal 契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 读取返回生效默认额度；写入 null 恢复系统默认预算，不表示无限额度。 */
export interface GoalPreferences { default_token_budget: number | null }

export interface SessionGoal {
  goal_id: string
  generation: number
  state_version: number
  objective: string
  status: 'active' | 'paused' | 'blocked' | 'usage_limited' | 'budget_limited' | 'complete'
  phase: string
  reason?: string
  reason_code?: string
  is_current: boolean
  active_seconds: number
  auto_turns: number
  effective_limits: { token_budget?: number; max_auto_turns?: number; max_active_seconds?: number }
  usage: { charged_tokens: number }
  usage_uncertain?: boolean
  acceptance_requirements?: string[]
  requirements_evidence?: { requirement: string; result: string; evidence_refs: string[] }[]
  final_response?: string
  current_execution_id?: string
  wait?: { reason: string; kind: string; task_ids?: string[]; next_check_at?: string }
}
/** 列表与控制通知只携带终态判定字段，不传目标正文或验收证据。 */
export type SessionGoalSummary = Pick<SessionGoal, 'status' | 'is_current' | 'state_version'>

export interface SessionGoalRequest {
  sessionId: string
  action: 'get' | 'create' | 'edit' | 'pause' | 'resume' | 'clear'
  requestId?: string
  expectedGoalId?: string
  expectedGeneration?: number
  objective?: string
}
export interface SessionGoalResult { goal: SessionGoal | null; execution_stopped: boolean }

/** 引擎 state_version 在目标所属会话内递增；不使用流式事件序号排序。 */
export function latestGoal(current: SessionGoal | null | undefined, incoming: SessionGoal | null): SessionGoal | null {
  if (current && incoming && current.state_version > incoming.state_version) return current
  return incoming
}
