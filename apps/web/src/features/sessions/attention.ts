/**
 * [INPUT]: 依赖会话投影、精简目标状态、宿主通知作用域和注入的状态读写。
 * [OUTPUT]: 区分准备、执行与收尾，保留本轮目标归属；准备就绪与目标停止不报完成。等待后台子代理，维护交互提醒、侧栏标记与通知队列。
 * [POS]: 会话提醒协调器；执行状态判定由调用方提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionNotificationScope } from '@monkeyai/host-bridge'
import type { SessionGoalSummary } from '@monkeyai/protocol'
import type { SessionNotice, SessionStatus, SessionView } from './types'

/**
 * 后台子代理还在跑：主轮次结束了，但它派出去的活没干完，这时候报"任务已完成"是假的。
 * 后台进程不算——它们常常是有意长期运行的服务（比如起个 dev server），等它们就永远不会通知了。
 */
export const hasRunningAgents = (view: Partial<Pick<SessionView, 'tasks'>> | undefined): boolean =>
  Boolean(view?.tasks?.some((task) => task.type === 'agent' && task.status === 'running'))

// 会话的"需要注意"状态：一个会话最多一条 attention，等待用户处理的审批/提问优先；
// notifications 是待 SessionNotifications 消费的队列，取走即清空。

export interface AttentionState {
  attention: Record<string, SessionNotice>
  notifications: SessionNotice[]
  notificationScope: SessionNotificationScope | null
  views: Record<string, SessionView>
}

export interface AttentionOptions {
  get(): AttentionState
  set(update: (state: AttentionState) => Partial<AttentionState>): void
  nextId(prefix: string): string
  /** 轮次结束时收掉还挂着的审批和提问 */
  cancelInteractions(sessionId: string): void
}

interface Activity { phase: 'preparing' | 'running' | 'settling'; goal: boolean }
interface StatusUpdate {
  scheduleFinished?: boolean
  continuing?: boolean
  agentsRunning?: boolean
  finished?: boolean
  goal?: SessionGoalSummary | null
}
const hasActiveGoal = (goal: StatusUpdate['goal']) => Boolean(goal?.is_current && goal.status === 'active')

export function createAttention(options: AttentionOptions) {
  const { get, set, nextId } = options
  /** 输入准备也要跟踪失败；只有实际进入执行的会话才能报完成。 */
  const active = new Map<string, Activity>()
  const clear = (id: string) =>
    set((state) => {
      const attention = { ...state.attention }
      delete attention[id]
      return { attention, notifications: state.notifications.filter((notice) => notice.sessionId !== id) }
    })
  const notify = (sessionId: string, kind: SessionNotice['kind'], request?: SessionNotice['request'], requestId?: string) => {
    const notice: SessionNotice = { id: nextId('notice'), sessionId, kind, request, requestId, scope: get().notificationScope, ...(kind === 'error' ? { message: get().views[sessionId]?.error } : {}) }
    set((state) => ({ attention: { ...state.attention, [sessionId]: notice }, notifications: [...state.notifications.filter((item) => item.sessionId !== sessionId), notice] }))
  }
  /** 中断保留临时记录供已读清理，不进通知队列；侧栏不将主动停止或断线视为待介入 */
  const mark = (sessionId: string, kind: SessionNotice['kind']) => {
    const notice: SessionNotice = { id: nextId('notice'), sessionId, kind, scope: get().notificationScope }
    set((state) => ({ attention: { ...state.attention, [sessionId]: notice } }))
  }
  /** 审批或提问的出现与消失同步到 attention */
  const syncRequest = (id: string) => {
    const view = get().views[id]
    const request = view?.ask ? 'approval' : view?.question ? 'input' : undefined
    const requestId = view?.ask?.id ?? view?.question?.requestId
    if (request && get().attention[id]?.requestId !== requestId) notify(id, 'request', request, requestId)
    else if (!request && get().attention[id]?.kind === 'request') clear(id)
  }
  /** 提交占位只开启准备；占位消失不结束已开始的执行。 */
  const trackPreparation = (id: string, pending: boolean) => {
    if (pending && !active.has(id)) {
      active.set(id, { phase: 'preparing', goal: false })
      clear(id)
    } else if (!pending && active.get(id)?.phase === 'preparing') active.delete(id)
  }
  /** 列表补缺失活动或确认准备已进入执行；保留本轮已确认的目标归属。 */
  const restore = (id: string, status: SessionStatus, { agentsRunning, goal }: Pick<StatusUpdate, 'agentsRunning' | 'goal'>) => {
    const activity = active.get(id)
    if (activity && activity.phase !== 'preparing') {
      activity.goal ||= hasActiveGoal(goal)
      return
    }
    if (status === 'running') active.set(id, { phase: 'running', goal: hasActiveGoal(goal) })
    else if (!activity && status === 'idle' && (agentsRunning || hasActiveGoal(goal))) active.set(id, { phase: 'settling', goal: hasActiveGoal(goal) })
  }
  /** 状态变化：开始运行时清掉旧提醒，结束时按结果通知。 */
  const trackStatus = (id: string, status: SessionStatus, { continuing = false, agentsRunning = false, finished = false, scheduleFinished = false, goal }: StatusUpdate = {}) => {
    if (finished && scheduleFinished) {
      active.delete(id)
      options.cancelInteractions(id)
      clear(id)
      return
    }
    const activity = active.get(id)
    const goalActive = hasActiveGoal(goal)
    if (goalActive && activity && activity.phase !== 'preparing') activity.goal = true
    if (status === 'running') {
      if (activity?.phase !== 'running') {
        active.set(id, { phase: 'running', goal: goalActive })
        clear(id)
      }
      return
    }
    // 空闲快照也可能来自拒收回滚。只有真实结束事件才能进入收尾。
    if (status === 'created' && activity?.phase === 'preparing') return
    if (status === 'idle') {
      if (!activity || activity.phase === 'preparing') return
      if (finished) activity.phase = 'settling'
      if (activity.phase !== 'settling' || goalActive) return
      // 本轮属于目标时，暂停、受阻、额度耗尽和清除都不能冒充目标完成。
      if (activity.goal && (!goal?.is_current || goal.status !== 'complete')) {
        active.delete(id)
        options.cancelInteractions(id)
        return
      }
    }
    // 会话能收新输入了，但派出去的后台子代理还没回来。保留执行记录，等最后一个收尾时再报完成；
    // 出错和中断不等：那是已经定性的结果，拖着只会让用户更晚知道。
    if (status === 'idle' && !continuing && agentsRunning && active.has(id)) return
    if (!active.delete(id)) return
    options.cancelInteractions(id)
    if (status === 'idle' && !continuing) notify(id, 'success')
    else if (status === 'error') notify(id, 'error')
    else if (status === 'interrupted') mark(id, 'interrupted')
    else clear(id)
  }
  return { active, clear, notify, mark, syncRequest, restore, trackPreparation, trackStatus }
}

export type Attention = ReturnType<typeof createAttention>
