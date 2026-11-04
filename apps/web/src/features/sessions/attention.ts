/**
 * [INPUT]: 依赖会话投影、宿主通知作用域和注入的状态读写。
 * [OUTPUT]: 提供后台子代理运行判定，跟踪执行结束及待响应交互，维护侧栏标记与提醒队列。
 * [POS]: 会话提醒协调器；执行状态判定由调用方提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionNotificationScope } from '@monkeyai/host-bridge'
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

export function createAttention(options: AttentionOptions) {
  const { get, set, nextId } = options
  /** 正在运行的会话；轮次结束时据此决定是否通知 */
  const running = new Set<string>()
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
  /** 状态变化：开始运行时清掉旧提醒，结束时按结果通知 */
  const trackStatus = (id: string, status: SessionStatus, continuing = false, agentsRunning = false) => {
    if (status === 'running') {
      if (!running.has(id)) {
        running.add(id)
        clear(id)
      }
      return
    }
    // 会话能收新输入了，但派出去的后台子代理还没回来。留在 running 里，等最后一个收尾时再报完成；
    // 出错和中断不等：那是已经定性的结果，拖着只会让用户更晚知道。
    if (status === 'idle' && !continuing && agentsRunning && running.has(id)) return
    if (!running.delete(id)) return
    options.cancelInteractions(id)
    if (status === 'idle' && !continuing) notify(id, 'success')
    else if (status === 'error') notify(id, 'error')
    else if (status === 'interrupted') mark(id, 'interrupted')
    else clear(id)
  }
  return { running, clear, notify, mark, syncRequest, trackStatus }
}

export type Attention = ReturnType<typeof createAttention>
