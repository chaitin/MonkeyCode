/**
 * [INPUT]: 依赖会话队列、消息来源标识和执行状态。
 * [OUTPUT]: 按具体阻塞原因提示恢复操作，发送单轮 PPT 排版校对，并等待该条请求实际执行结束。
 * [POS]: PPT 修复与会话队列之间的边界，不把入队成功当作修复完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSessions } from './store'

export async function sendPptxRepairBatch(sessionId: string, prompt: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const current = useSessions.getState(), session = current.views[sessionId]
  if (!current.ready) throw new Error('会话连接已断开，请等待重新连接后再校对排版。')
  if (!session) throw new Error('当前会话尚未加载完成，请重新打开会话后再试。')
  if (session.ask) throw new Error('有一项操作等待你授权，请先在聊天区完成授权选择，再校对排版。')
  if (session.question) throw new Error('有一个问题等待你回答，请先在聊天区回答，再校对排版。')
  if (session.status === 'running') throw new Error('AI 正在处理当前任务，请等本轮回复结束后再校对排版。')
  if (session.sending || session.queue?.submittingId) throw new Error('消息正在发送，请稍后再校对排版。')
  if (session.queue?.dispatchingId) throw new Error('有一条消息的发送结果尚未确认，请先在聊天区的待发送消息中确认状态，再校对排版。')
  if (session.queue?.messages.length) {
    throw new Error(session.queue.paused
      ? '聊天区还有待发送消息，且队列已暂停；请先发送或移除这些消息，再校对排版。'
      : '聊天区还有待发送消息，请先发送或移除这些消息，再校对排版。')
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
    const abort = () => finish(new Error('排版校对已停止。'))
    const check = () => {
      const state = useSessions.getState(), view = state.views[sessionId]
      if (!state.ready || !view) { finish(new Error('会话连接已断开，排版校对已停止。')); return }
      const landed = view.messages.some(message => message.role === 'user' && message.queueMessageId === id)
      if (view.status === 'running' && (landed || view.queue?.submittingId === id)) runningSeen = true
      if (runningSeen && (view.status === 'error' || view.status === 'interrupted')) { finish(new Error('本轮排版校对未完成，已停止后续修复。')); return }
      if (accepted && runningSeen && landed && view.status === 'idle' && !view.sending && !view.queue?.submittingId && !view.queue?.dispatchingId && !view.ask && !view.question) finish()
      else if (!runningSeen && accepted && view.queue?.messages.some(message => message.id === id) && (view.queue.paused && view.queue.submittingId !== id || view.queue.dispatchingId === id && !view.queue.submittingId)) finish(new Error('修复请求尚未执行，请在聊天区的待发送消息中确认状态后重试。'))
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
