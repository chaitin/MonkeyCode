/**
 * [INPUT]: 依赖会话队列、消息来源标识和执行状态。
 * [OUTPUT]: 以稳定原因码区分阻塞和中断，发送单轮 PPT 排版校对，并等待该条请求实际执行结束。
 * [POS]: PPT 修复与会话队列之间的边界，不把入队成功当作修复完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSessions } from './store'

export async function sendPptxRepairBatch(sessionId: string, prompt: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const current = useSessions.getState(), session = current.views[sessionId]
  if (!current.ready) throw new Error('repair_disconnected')
  if (!session) throw new Error('repair_no_session')
  if (session.ask) throw new Error('repair_approval')
  if (session.question) throw new Error('repair_question')
  if (session.status === 'running') throw new Error('repair_busy')
  if (session.sending || session.queue?.submittingId) throw new Error('repair_sending')
  if (session.queue?.dispatchingId) throw new Error('repair_dispatching')
  if (session.queue?.messages.length) {
    throw new Error(session.queue.paused
      ? 'repair_paused'
      : 'repair_queued')
  }
  const id = crypto.randomUUID()
  await new Promise<void>((resolve, reject) => {
    let accepted = false, settled = false, runningSeen = false
    let unsubscribe = () => {}
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      unsubscribe()
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(new Error('repair_aborted'))
    const check = () => {
      const state = useSessions.getState(), view = state.views[sessionId]
      if (!state.ready || !view) { finish(new Error('repair_connection_lost')); return }
      const landed = view.messages.some(message => message.role === 'user' && message.queueMessageId === id)
      if (view.status === 'running' && (landed || view.queue?.submittingId === id)) runningSeen = true
      if (runningSeen && (view.status === 'error' || view.status === 'interrupted')) { finish(new Error('repair_interrupted')); return }
      if (accepted && runningSeen && landed && view.status === 'idle' && !view.sending && !view.queue?.submittingId && !view.queue?.dispatchingId && !view.ask && !view.question) finish()
      else if (!runningSeen && accepted && view.queue?.messages.some(message => message.id === id) && (view.queue.paused && view.queue.submittingId !== id || view.queue.dispatchingId === id && !view.queue.submittingId)) finish(new Error('repair_not_started'))
    }
    unsubscribe = useSessions.subscribe(check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    void current.queue({ sessionId, action: 'add', id, text: prompt, sendIfIdle: true }).then(() => {
      accepted = true
      check()
    }, finish)
  })
}
