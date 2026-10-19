/**
 * [INPUT]: 依赖会话视图、审批/提问协议和当前请求提醒。
 * [OUTPUT]: 按会话排队展示交互，收口回答、撤回和断线放弃等待。
 * [POS]: 界面交互协调器；界面离开与用户拒绝使用不同回复。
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
  beforeQuestionAnswer?(request: QuestionRequest, answers: Answer[]): Promise<void>
  submitAnswer?(request: InteractionAnswerRequest): Promise<void>
  readInteraction?(reference: InteractionReference, signal: AbortSignal): Promise<InteractionBody>
  failed?(error: unknown): void
}

type ReplyMetadata = { requestId: string; interactionVersion: string }
type Waiting = ({ kind: 'permission'; ask: PermissionAsk } | { kind: 'question'; ask: QuestionAsk }) & { rpc?: ReplyMetadata; submitting?: boolean; submission?: Promise<void>; reference?: InteractionReference; reading?: AbortController }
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
      enqueue(req.sessionId, { kind: 'question', rpc: metadata(req._meta), ask: { requestId: req.requestId, version: metadata(req._meta)?.interactionVersion, questions: req.questions, resolve } })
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
    entry.submitting = true
    entry.submission = options.submitAnswer({ sessionId: id, ...entry.rpc, answerId: crypto.randomUUID(), response }).then(() => {
      const entries = waiting.get(id) ?? []
      if (!entries.includes(entry)) return
      release(entry, true)
      const retained = entries.filter(value => value !== entry)
      if (retained.length) waiting.set(id, retained)
      else waiting.delete(id)
      showNext(id)
    }, error => { entry.submitting = false; options.failed?.(error); throw error })
    void entry.submission.catch(() => {})
    return true
  }

  const answer = (id: string, optionId: string) => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'permission' || entry.ask.loading || entry.ask.error || !entry.ask.options.some(option => option.optionId === optionId)) return
    if (submit(id, entry, { outcome: { outcome: 'selected', optionId } })) return
    entry.ask.resolve({ outcome: { outcome: 'selected', optionId } })
    advance(id)
  }
  const questionSaves = new Map<Waiting, Promise<void>>()
  const answerQuestion = (id: string, answers: Answer[]): Promise<void> => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'question' || entry.ask.loading || entry.ask.error) return Promise.resolve()
    const active = questionSaves.get(entry)
    if (active) return active
    const save = (async () => {
      if (options.beforeQuestionAnswer) await options.beforeQuestionAnswer({ sessionId: id, requestId: entry.ask.requestId, questions: entry.ask.questions }, answers)
      if (waiting.get(id)?.[0] !== entry) return
      if (submit(id, entry, { answers })) { await entry.submission; return }
      entry.ask.resolve({ answers })
      advance(id)
    })().finally(() => { questionSaves.delete(entry) })
    questionSaves.set(entry, save)
    return save
  }
  const dismissQuestion = (id: string) => {
    const entry = waiting.get(id)?.[0]
    if (entry?.kind !== 'question' || entry.ask.loading || entry.ask.error) return
    if (submit(id, entry, { cancelled: true })) return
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
