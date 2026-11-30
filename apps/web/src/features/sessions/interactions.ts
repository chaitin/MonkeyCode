/**
 * [INPUT]: 依赖会话视图、审批/提问协议和当前请求提醒。
 * [OUTPUT]: 按会话排队展示交互，制作提问等Host原文核定后展示，失效确认回传独立 invalidated 结果且不生成答案；可信保存后发布 answerSaved 再回传，RPC重试复用受理ID；审批返回提交完成状态供卡片等待。
 * 按题传递自定义输入的语言，仅供本地保存。回答回执沿用协议定义的原始答案。
 * 重试时更换答案会返回本地原因码，显示方按当前语言说明如何重发。
 * [POS]: 界面交互协调器；有完成回执的错误交给卡片，跳过问题的异步失败单独通知；界面离开与用户拒绝使用不同回复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { Answer, QuestionRequest, QuestionResponse, RequestCancelled } from '@/services/acp'
import type { PermissionAsk, QuestionAsk, SessionStatus, SessionView } from './types'
import { ErrorCode, type InteractionAnswerRequest, type InteractionBody, type InteractionReference } from '@monkeyai/protocol'
import { errorMessage } from '../../shared/errors.ts'

export interface InteractionOptions {
  views(): Record<string, SessionView>
  patchView(id: string, fn: (view: SessionView) => SessionView): void
  ensureView(id: string): void
  setStatus(id: string, status: SessionStatus): void
  syncRequest(id: string): void
  nextId(prefix: string): string
  prepareQuestionAnswer?(request: QuestionRequest): Promise<{ questions: QuestionRequest['questions']; saveAnswer(answers: Answer[], inputLanguages?: readonly string[]): Promise<void> }> | undefined
  beforeQuestionAnswer?(request: QuestionRequest, answers: Answer[], inputLanguages?: readonly string[]): Promise<void>
  submitAnswer?(request: InteractionAnswerRequest): Promise<void>
  readInteraction?(reference: InteractionReference, signal: AbortSignal): Promise<InteractionBody>
  failed?(error: unknown): void
}

type ReplyMetadata = { requestId: string; interactionVersion: string }
type Waiting = ({ kind: 'permission'; ask: PermissionAsk } | { kind: 'question'; ask: QuestionAsk }) & { rpc?: ReplyMetadata; submitting?: boolean; submission?: Promise<void>; reference?: InteractionReference; reading?: AbortController; saveAnswer?: (answers: Answer[], inputLanguages?: readonly string[]) => Promise<void>; savedAnswers?: string; answerId?: string; submittedResponse?: string; invalidated?: boolean }
const metadata = (value: unknown): ReplyMetadata | undefined => {
  const meta = value as { answerMethod?: unknown; requestId?: unknown; interactionVersion?: unknown } | undefined
  return meta?.answerMethod === '_monkeyai/session/interaction/answer' && typeof meta.requestId === 'string' && typeof meta.interactionVersion === 'string' ? { requestId: meta.requestId, interactionVersion: meta.interactionVersion } : undefined
}

export function createInteractions(options: InteractionOptions) {
  const { views, patchView, ensureView, setStatus, syncRequest, nextId } = options
  const waiting = new Map<string, Waiting[]>()
  const cancelled = new Set<string>()
  const cancellationKey = (id: string, version: string) => JSON.stringify([id, version])

  const showNext = (id: string) => {
    const next = waiting.get(id)?.[0]
    patchView(id, view => ({ ...view, ask: next?.kind === 'permission' ? next.ask : null, question: next?.kind === 'question' ? next.ask : null }))
    syncRequest(id)
    if (next?.reference && !next.ask.error) loadBody(id, next)
  }
  const enqueue = (id: string, entry: Waiting) => {
    ensureView(id)
    setStatus(id, 'running')
    const entries = waiting.get(id) ?? []
    entries.push(entry)
    waiting.set(id, entries)
    if (entries.length === 1) showNext(id)
  }
  const release = (entry: Waiting, abandoned: boolean) => {
    entry.reading?.abort()
    const meta = abandoned || entry.rpc ? { _meta: { abandoned: true } } : {}
    if (entry.kind === 'permission') entry.ask.resolve({ outcome: { outcome: 'cancelled' }, ...meta })
    else entry.ask.resolve({ cancelled: true, ...meta })
  }
  const advance = (id: string) => {
    const entries = waiting.get(id)
    entries?.shift()
    if (!entries?.length) waiting.delete(id)
    showNext(id)
  }

  const staleQuestion = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'production_confirmation_changed'
  const expireQuestion = async (id: string, entry: Extract<Waiting, { kind: 'question' }>) => {
    if (!waiting.get(id)?.includes(entry)) return
    entry.invalidated = true
    entry.reading?.abort()
    entry.reading = undefined
    entry.ask = { ...entry.ask, questions: [], loading: true, error: undefined, retry: undefined }
    if (waiting.get(id)?.[0] === entry) showNext(id)
    try {
      if (submit(id, entry, { invalidated: true })) { await entry.submission; return }
      entry.ask.resolve({ invalidated: true })
      const retained = (waiting.get(id) ?? []).filter(value => value !== entry)
      if (retained.length) waiting.set(id, retained); else waiting.delete(id)
      showNext(id)
    } catch (error) {
      if (!waiting.get(id)?.includes(entry)) return
      entry.ask = { ...entry.ask, loading: false, error: errorMessage(error), retry: () => { void expireQuestion(id, entry) } }
      if (waiting.get(id)?.[0] === entry) showNext(id)
    }
  }

  const prepareQuestion = (id: string, entry: Extract<Waiting, { kind: 'question' }>, request: QuestionRequest) => {
    if (entry.reading) return
    const pending = options.prepareQuestionAnswer?.(request)
    if (!pending) { entry.ask = { ...entry.ask, loading: false }; return }
    const abort = new AbortController()
    entry.reading = abort
    entry.ask = { ...entry.ask, loading: true, error: undefined, retry: () => prepareQuestion(id, entry, request) }
    if (waiting.get(id)?.[0] === entry) showNext(id)
    const current = () => !abort.signal.aborted && entry.reading === abort && Boolean(waiting.get(id)?.includes(entry))
    void pending.then(prepared => {
      if (!current()) return
      entry.saveAnswer = prepared.saveAnswer
      entry.ask = { ...entry.ask, questions: prepared.questions, loading: false, error: undefined, retry: undefined }
    }, async error => {
      if (!current()) return
      if (staleQuestion(error)) { await expireQuestion(id, entry); return }
      entry.ask = { ...entry.ask, loading: false, error: errorMessage(error) }
    }).finally(() => {
      if (entry.reading === abort) entry.reading = undefined
      if (!abort.signal.aborted && waiting.get(id)?.[0] === entry) showNext(id)
    })
  }

  const loadBody = (id: string, entry: Waiting) => {
    if (!entry.reference || entry.reading || waiting.get(id)?.[0] !== entry) return
    const reference = entry.reference, abort = new AbortController()
    entry.reading = abort
    entry.ask = { ...entry.ask, loading: true, error: undefined }
    showNext(id)
    const current = () => !abort.signal.aborted && entry.reading === abort && Boolean(waiting.get(id)?.includes(entry))
    const task = options.readInteraction ? options.readInteraction(reference, abort.signal) : Promise.reject(new Error(ErrorCode.interactionReadsUnavailable))
    void task.then(body => {
      if (!current()) return
      if (entry.kind === 'permission') {
        const params = body.params as unknown as RequestPermissionRequest
        entry.ask = { ...entry.ask, toolCall: params.toolCall, options: params.options, loading: false, error: undefined, retry: undefined }
      } else {
        const params = body.params as unknown as QuestionRequest
        entry.ask = { ...entry.ask, questions: params.questions, loading: false, error: undefined, retry: undefined }
        entry.reference = undefined
        entry.reading = undefined
        prepareQuestion(id, entry, { sessionId: id, requestId: entry.ask.requestId, questions: params.questions })
      }
      entry.reference = undefined
      if (waiting.get(id)?.[0] === entry) showNext(id)
    }, error => {
      if (!current()) return
      const reason = errorMessage(error) || ErrorCode.interactionReadFailed
      if (reason === ErrorCode.interactionNotFound || reason === ErrorCode.interactionAlreadyResolved) {
        release(entry, true)
        const retained = (waiting.get(id) ?? []).filter(value => value !== entry)
        if (retained.length) waiting.set(id, retained); else waiting.delete(id)
      } else entry.ask = { ...entry.ask, loading: false, error: reason }
      showNext(id)
    }).finally(() => { if (entry.reading === abort) entry.reading = undefined })
  }

  const onReference = (reference: InteractionReference): Promise<unknown> => {
    const id = reference.sessionId
    if (cancelled.has(cancellationKey(id, reference.interactionVersion))) return Promise.resolve({ _meta: { abandoned: true } })
    return new Promise(resolve => {
      const rpc = { requestId: reference.requestId, interactionVersion: reference.interactionVersion }
      const entry: Waiting = reference.kind === 'permission'
        ? { kind: 'permission', rpc, reference, ask: { id: nextId('ask'), toolCall: { toolCallId: reference.requestId }, options: [], resolve, loading: true } }
        : { kind: 'question', rpc, reference, ask: { requestId: reference.requestId, version: reference.interactionVersion, questions: [], resolve, loading: true } }
      entry.ask.retry = () => loadBody(id, entry)
      enqueue(id, entry)
    })
  }

  const onPermission = (req: RequestPermissionRequest): Promise<RequestPermissionResponse> =>
    new Promise(resolve => {
      enqueue(req.sessionId, { kind: 'permission', rpc: metadata(req._meta), ask: { id: nextId('ask'), toolCall: req.toolCall, options: req.options, resolve } })
    })
  const onQuestion = (req: QuestionRequest): Promise<QuestionResponse> =>
    new Promise(resolve => {
      const entry: Extract<Waiting, { kind: 'question' }> = { kind: 'question', rpc: metadata(req._meta), ask: { requestId: req.requestId, version: metadata(req._meta)?.interactionVersion, questions: req.questions, resolve, loading: Boolean(options.prepareQuestionAnswer) } }
      enqueue(req.sessionId, entry)
      prepareQuestion(req.sessionId, entry, req)
      if (waiting.get(req.sessionId)?.[0] === entry) showNext(req.sessionId)
    })

  const onRequestCancelled = (info: RequestCancelled) => {
    if (info.interactionVersion) {
      cancelled.add(cancellationKey(info.sessionId, info.interactionVersion))
      if (cancelled.size > 1024) cancelled.delete(cancelled.values().next().value!)
    }
    const retained: Waiting[] = []
    for (const entry of waiting.get(info.sessionId) ?? []) {
      const sameVersion = !info.interactionVersion || entry.rpc?.interactionVersion === info.interactionVersion
      const matches = sameVersion && (entry.rpc ? entry.rpc.requestId === info.requestId : entry.kind === 'question' ? entry.ask.requestId === info.requestId : entry.ask.toolCall.toolCallId === (info.toolCallId ?? info.requestId))
      if (matches) release(entry, false)
      else retained.push(entry)
    }
    if (retained.length) waiting.set(info.sessionId, retained)
    else waiting.delete(info.sessionId)
    showNext(info.sessionId)
  }

  const submit = (id: string, entry: Waiting, response: Record<string, unknown>): boolean => {
    if (!entry.rpc || !options.submitAnswer) return false
    if (entry.submitting) return true
    const serialized = JSON.stringify(response)
    if (entry.submittedResponse && entry.submittedResponse !== serialized) throw new Error('interaction_answer_pending')
    entry.submittedResponse = serialized
    entry.answerId ??= crypto.randomUUID()
    entry.submitting = true
    entry.submission = options.submitAnswer({ sessionId: id, ...entry.rpc, answerId: entry.answerId, response }).then(() => {
      const entries = waiting.get(id) ?? []
      if (!entries.includes(entry)) return
      release(entry, true)
      const retained = entries.filter(value => value !== entry)
      if (retained.length) waiting.set(id, retained)
      else waiting.delete(id)
      showNext(id)
    }, error => { entry.submitting = false; throw error })
    void entry.submission.catch(() => {})
    return true
  }

  const answer = (id: string, optionId: string) => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'permission' || entry.ask.loading || entry.ask.error || !entry.ask.options.some(option => option.optionId === optionId)) return
    if (submit(id, entry, { outcome: { outcome: 'selected', optionId } })) return entry.submission
    entry.ask.resolve({ outcome: { outcome: 'selected', optionId } })
    advance(id)
  }
  const questionSaves = new Map<Waiting, Promise<void>>()
  const answerQuestion = (id: string, answers: Answer[], inputLanguages?: readonly string[]): Promise<void> => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'question' || entry.ask.loading || entry.ask.error) return Promise.resolve()
    const active = questionSaves.get(entry)
    if (active) return active
    const save = (async () => {
      const captured = structuredClone(answers), serialized = JSON.stringify(captured)
      if (entry.savedAnswers && entry.savedAnswers !== serialized) throw new Error('interaction_answer_saved')
      if (!entry.savedAnswers) {
        if (entry.saveAnswer) await entry.saveAnswer(captured, inputLanguages)
        else if (options.beforeQuestionAnswer) await options.beforeQuestionAnswer({ sessionId: id, requestId: entry.ask.requestId, questions: entry.ask.questions }, captured, inputLanguages)
        entry.savedAnswers = serialized
        entry.ask = { ...entry.ask, answerSaved: true }
        if (waiting.get(id)?.[0] === entry) showNext(id)
      }
      if (waiting.get(id)?.[0] !== entry) return
      if (submit(id, entry, { answers: captured })) { await entry.submission; return }
      entry.ask.resolve({ answers: captured })
      advance(id)
    })().catch(async error => {
      if (!entry.savedAnswers && staleQuestion(error)) { await expireQuestion(id, entry); return }
      throw error
    }).finally(() => { questionSaves.delete(entry) })
    questionSaves.set(entry, save)
    return save
  }
  const dismissQuestion = (id: string) => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'question' || entry.submitting || entry.ask.loading || entry.savedAnswers) return
    if (entry.invalidated) { void expireQuestion(id, entry); return }
    if (submit(id, entry, { cancelled: true })) {
      void entry.submission?.catch(error => options.failed?.(error))
      return
    }
    entry.ask.resolve({ cancelled: true })
    advance(id)
  }

  /** 断线与账号切换只放弃投递；引擎已撤回或轮次结束时按原取消通知收尾。 */
  const cancelAll = (id: string, abandoned = false) => {
    for (const entry of waiting.get(id) ?? []) release(entry, abandoned)
    waiting.delete(id)
    patchView(id, view => ({ ...view, ask: null, question: null }))
  }

  return { onPermission, onQuestion, onReference, onRequestCancelled, answer, answerQuestion, dismissQuestion, cancelAll }
}

export type Interactions = ReturnType<typeof createInteractions>
