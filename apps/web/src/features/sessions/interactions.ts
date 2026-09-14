import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { Answer, QuestionRequest, QuestionResponse, RequestCancelled } from '@/services/acp'
import type { PermissionAsk, QuestionAsk, SessionStatus, SessionView } from './types'

// 审批与提问的 Promise 管道：运行时的请求挂在 view 上等用户回答，回答、跳过、作废都在这里收口。
// 同一会话只保留一个待处理的审批或提问，新的到来时旧的按取消处理。

export interface InteractionOptions {
  views(): Record<string, SessionView>
  patchView(id: string, fn: (view: SessionView) => SessionView): void
  ensureView(id: string): void
  setStatus(id: string, status: SessionStatus): void
  syncRequest(id: string): void
  nextId(prefix: string): string
}

export function createInteractions(options: InteractionOptions) {
  const { views, patchView, ensureView, setStatus, syncRequest, nextId } = options

  const onPermission = (req: RequestPermissionRequest): Promise<RequestPermissionResponse> =>
    new Promise((resolve) => {
      ensureView(req.sessionId)
      setStatus(req.sessionId, 'running')
      views()[req.sessionId].ask?.resolve({ outcome: { outcome: 'cancelled' } })
      const ask: PermissionAsk = { id: nextId('ask'), toolCall: req.toolCall, options: req.options, resolve }
      patchView(req.sessionId, (v) => ({ ...v, ask }))
      syncRequest(req.sessionId)
    })

  const onQuestion = (req: QuestionRequest): Promise<QuestionResponse> =>
    new Promise((resolve) => {
      ensureView(req.sessionId)
      setStatus(req.sessionId, 'running')
      views()[req.sessionId].question?.resolve({ cancelled: true })
      const ask: QuestionAsk = { requestId: req.requestId, questions: req.questions, resolve }
      patchView(req.sessionId, (v) => ({ ...v, question: ask }))
      syncRequest(req.sessionId)
    })

  /** 审批/提问不再需要回答（引擎撤回，或切到免审批后运行时代为放行）：把卡片收掉，不算用户回答 */
  const onRequestCancelled = (info: RequestCancelled) => {
    patchView(info.sessionId, (v) => {
      if (v.question?.requestId === info.requestId) {
        v.question.resolve({ cancelled: true })
        return { ...v, question: null }
      }
      if (v.ask && v.ask.toolCall.toolCallId === (info.toolCallId ?? info.requestId)) {
        v.ask.resolve({ outcome: { outcome: 'cancelled' } })
        return { ...v, ask: null }
      }
      return v
    })
    syncRequest(info.sessionId)
  }

  const answer = (id: string, optionId: string) => {
    const ask = views()[id]?.ask
    if (!ask) return
    ask.resolve({ outcome: { outcome: 'selected', optionId } })
    patchView(id, (v) => ({ ...v, ask: null }))
    syncRequest(id)
  }

  const answerQuestion = (id: string, answers: Answer[]) => {
    const q = views()[id]?.question
    if (!q) return
    q.resolve({ answers })
    patchView(id, (v) => ({ ...v, question: null }))
    syncRequest(id)
  }

  const dismissQuestion = (id: string) => {
    const q = views()[id]?.question
    if (!q) return
    q.resolve({ cancelled: true })
    patchView(id, (v) => ({ ...v, question: null }))
    syncRequest(id)
  }

  /** 轮次结束或断线：还挂着的审批按取消回复，提问按跳过回复 */
  const cancelAll = (id: string) =>
    patchView(id, (view) => {
      view.ask?.resolve({ outcome: { outcome: 'cancelled' } })
      view.question?.resolve({ cancelled: true })
      return { ...view, ask: null, question: null }
    })

  return { onPermission, onQuestion, onRequestCancelled, answer, answerQuestion, dismissQuestion, cancelAll }
}

export type Interactions = ReturnType<typeof createInteractions>
