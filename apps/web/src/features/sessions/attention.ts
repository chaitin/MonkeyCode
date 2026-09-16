import type { SessionNotificationScope } from '@monkeyai/host-bridge'
import type { SessionNotice, SessionStatus, SessionView } from './types'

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
  /** 只点亮侧栏圆点、不进提醒队列：中断是用户自己停止或断线造成的，不值得弹窗 */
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
  const trackStatus = (id: string, status: SessionStatus, continuing = false) => {
    if (status === 'running') {
      if (!running.has(id)) {
        running.add(id)
        clear(id)
      }
      return
    }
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
