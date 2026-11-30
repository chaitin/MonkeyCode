/**
 * [INPUT]: 依赖真实交互协调器与最小会话视图。
 * [OUTPUT]: 验证请求排队、来源绑定、先落盘再发布已保存状态与回传、同ID幂等重试、跳过失败通知、失效制作确认自动取消，以及撤回、断线放弃和迟到隔离。
 * [POS]: 多端审批的界面语义回归；自动关闭不能生成用户答案。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import type { SessionView } from '../src/features/sessions/types'
import type { InteractionOptions } from '../src/features/sessions/interactions'
import { randomUUID } from 'node:crypto'
import type { QuestionRequest } from '../src/services/acp'

function fixture(extra: Partial<InteractionOptions> = {}) {
  const views: Record<string, SessionView> = {}
  let id = 0
  const interactions = createInteractions({ views: () => views, ensureView: key => { views[key] ??= { id: key, ask: null, question: null } as SessionView }, patchView: (key, change) => { if (views[key]) views[key] = change(views[key]) }, setStatus: (key, status) => { views[key].status = status }, syncRequest() {}, nextId: prefix => prefix + (++id), ...extra })
  return { interactions, views }
}
const permission = (toolCallId: string) => ({ sessionId: 's', toolCall: { toolCallId }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' as const }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const }] })
const question = (requestId: string): QuestionRequest => ({ sessionId: 's', requestId, questions: [{ header: '视频确认', question: '验收片段3？', multiSelect: false, options: [{ label: '需要修改', description: 'Agent修改的顺序' }, { label: '确认采用并继续', description: 'Agent修改的说明' }] }] })

test('production answers save before durable RPC, deduplicate and preserve the next queued question', async () => {
  const calls: string[] = []
  let saved!: () => void, acknowledged!: () => void
  const saving = new Promise<void>(resolve => { saved = resolve })
  const submitting = new Promise<void>(resolve => { acknowledged = resolve })
  const f = fixture({
    beforeQuestionAnswer: async () => { calls.push('save'); await saving },
    submitAnswer: async () => { calls.push('rpc'); await submitting },
  })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'production', questions: [], _meta: { requestId: 'production', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  const next = f.interactions.onQuestion({ sessionId: 's', requestId: 'next', questions: [] })
  const first = f.interactions.answerQuestion('s', [])
  assert.equal(f.interactions.answerQuestion('s', []), first)
  assert.deepEqual(calls, ['save'])
  assert.notEqual(f.views.s.question?.answerSaved, true, '保存尚未完成不能放开仅回传重试')
  saved()
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(calls, ['save', 'rpc'])
  assert.equal(f.views.s.question?.requestId, 'production')
  assert.equal(f.views.s.question?.answerSaved, true, '可信保存完成后、回执返回前发布已保存状态')
  acknowledged()
  await first; await response
  assert.equal(f.views.s.question?.requestId, 'next')
  f.interactions.dismissQuestion('s')
  await next
})

test('a failed production save or RPC keeps the question retryable without advancing the queue', async () => {
  let failSave = true, failRpc = true
  const f = fixture({
    beforeQuestionAnswer: async () => { if (failSave) throw new Error('save_failed') },
    submitAnswer: async () => { if (failRpc) throw new Error('rpc_failed') },
  })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'production', questions: [], _meta: { requestId: 'production', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  await assert.rejects(f.interactions.answerQuestion('s', []), /save_failed/)
  assert.equal(f.views.s.question?.requestId, 'production')
  assert.notEqual(f.views.s.question?.answerSaved, true, '保存失败后仍需重新校验业务前提')
  failSave = false
  await assert.rejects(f.interactions.answerQuestion('s', []), /rpc_failed/)
  assert.equal(f.views.s.question?.requestId, 'production')
  assert.equal(f.views.s.question?.answerSaved, true, '仅回执失败不能退回未保存状态')
  failRpc = false
  await f.interactions.answerQuestion('s', [])
  await response
  assert.equal(f.views.s.question, null)
})

test('dismissing a question reports a failed background submission and preserves retry', async () => {
  const notices: unknown[] = [], requests: unknown[] = []
  let fail = true
  const f = fixture({ submitAnswer: async request => { requests.push(request); if (fail) throw new Error('dismiss_failed') }, failed: error => notices.push(error) })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'question', questions: [], _meta: { requestId: 'question', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  f.interactions.dismissQuestion('s')
  f.interactions.dismissQuestion('s')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notices.length, 1)
  assert.match(String(notices[0]), /dismiss_failed/)
  assert.equal(f.views.s.question?.requestId, 'question')
  fail = false
  f.interactions.dismissQuestion('s')
  await response
  assert.deepEqual(requests[1], requests[0], '重试跳过仍复用受理 ID 和回答')
  assert.equal(f.views.s.question, null)
})

test('question identity binds at delivery and a failed RPC retries only the committed answer with the same answer ID', async () => {
  const calls: any[] = []
  let bound = 'original', saved = 0, fail = true
  const f = fixture({
    prepareQuestionAnswer: async request => {
      const identity = bound
      return { questions: request.questions, saveAnswer: async () => { assert.equal(identity, 'original'); saved++ } }
    },
    submitAnswer: async request => { calls.push(request); if (fail) throw new Error('ack_lost') },
  })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'production', questions: [], _meta: { requestId: 'production', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  bound = 'replacement'
  await new Promise(resolve => setImmediate(resolve))
  const answers = [{ header: '本段起始方式', question: '如何开始？', selected: ['不使用首帧，直接生成视频'] }]
  await assert.rejects(f.interactions.answerQuestion('s', answers), /ack_lost/)
  assert.equal(saved, 1)
  assert.equal(f.views.s.question?.requestId, 'production')
  await assert.rejects(f.interactions.answerQuestion('s', [{ ...answers[0], selected: ['生成新首帧'] }]), { message: 'interaction_answer_saved' })
  f.interactions.dismissQuestion('s')
  assert.equal(f.views.s.question?.requestId, 'production', '已保存的确认不能再用取消覆盖')
  fail = false
  await f.interactions.answerQuestion('s', answers)
  await response
  assert.equal(saved, 1, '重试回传不重新写已消费的确认')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].answerId, calls[1].answerId, '受理回执丢失也必须复用幂等ID')
  assert.deepEqual(calls[0].response, calls[1].response)
  assert.equal(f.views.s.question, null)
})

test('cancelling during a production save cannot answer or remove the next prompt', async () => {
  let saved!: () => void
  const calls: unknown[] = []
  const f = fixture({ beforeQuestionAnswer: () => new Promise<void>(resolve => { saved = resolve }), submitAnswer: async request => { calls.push(request) } })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'production', questions: [] })
  const save = f.interactions.answerQuestion('s', [])
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'production', reason: 'answered_elsewhere' })
  await response
  const next = f.interactions.onQuestion({ sessionId: 's', requestId: 'next', questions: [] })
  saved(); await save
  assert.deepEqual(calls, [])
  assert.equal(f.views.s.question?.requestId, 'next')
  assert.notEqual(f.views.s.question?.answerSaved, true, '旧请求的迟到保存不能污染新问题')
  f.interactions.dismissQuestion('s'); await next
})

test('production questions wait for canonical Host content before becoming answerable', async () => {
  let ready!: (value: { questions: QuestionRequest['questions']; saveAnswer(answers: unknown): Promise<void> }) => void
  const saved: unknown[] = []
  const { interactions, views } = fixture({ prepareQuestionAnswer: () => new Promise(resolve => { ready = resolve }) })
  const rewritten = question('video-q'), canonical = [{ ...rewritten.questions[0]!, options: [...rewritten.questions[0]!.options].reverse() }]
  const pending = interactions.onQuestion(rewritten)
  assert.equal(views.s.question?.loading, true)
  await interactions.answerQuestion('s', [])
  interactions.dismissQuestion('s')
  assert.equal(saved.length, 0)
  ready({ questions: canonical, saveAnswer: async answers => { saved.push(answers) } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(views.s.question?.loading, false)
  assert.deepEqual(views.s.question?.questions, canonical)
  const answers = [{ header: '视频确认', question: '验收片段3？', selected: ['需要修改'] }]
  await interactions.answerQuestion('s', answers)
  assert.deepEqual(await pending, { answers })
  assert.deepEqual(saved, [answers])
})

test('custom production feedback is saved and returned to the Agent verbatim', async () => {
  const saved: unknown[] = []
  const { interactions, views } = fixture({ prepareQuestionAnswer: async request => ({ questions: request.questions, saveAnswer: async answers => { saved.push(answers) } }) })
  const pending = interactions.onQuestion(question('image-feedback'))
  await new Promise(resolve => setImmediate(resolve))
  const q = views.s.question!.questions[0]!
  const answers = [{ header: q.header, question: q.question, selected: ['需要修改啊，前面片段里都是中午的阳光了，你这个还是清晨'], custom: true }]
  await interactions.answerQuestion('s', answers)
  assert.deepEqual(saved, [answers])
  assert.deepEqual(await pending, { answers })
  assert.equal(views.s.question, null)
})

test('failed Host question preparation permits retry or cancellation but never saves an answer', async () => {
  let preparations = 0, saves = 0
  const { interactions, views } = fixture({ prepareQuestionAnswer: async request => {
    preparations++
    if (preparations === 1) throw new Error('制作确认已变化')
    return { questions: request.questions, saveAnswer: async () => { saves++ } }
  } })
  const first = interactions.onQuestion(question('first'))
  await new Promise(resolve => setImmediate(resolve))
  assert.match(views.s.question?.error ?? '', /确认已变化/)
  await interactions.answerQuestion('s', [])
  assert.equal(saves, 0)
  views.s.question?.retry?.(); views.s.question?.retry?.()
  assert.equal(preparations, 2, '读取中重试去重')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(views.s.question?.error, undefined)
  interactions.dismissQuestion('s'); await first
  const failed = fixture({ prepareQuestionAnswer: async () => { throw new Error('制作确认已变化') } })
  const cancelled = failed.interactions.onQuestion(question('cancel'))
  await new Promise(resolve => setImmediate(resolve))
  failed.interactions.dismissQuestion('s')
  assert.deepEqual(await cancelled, { cancelled: true })
  assert.equal(saves, 0)
})

const staleConfirmation = () => Object.assign(new Error('制作确认已变化，本次回答尚未保存'), { code: 'production_confirmation_changed' })

test('stale preparation closes automatically without showing an error or saving an answer', async () => {
  let saves = 0
  const { interactions, views } = fixture({ prepareQuestionAnswer: async () => { throw staleConfirmation() }, beforeQuestionAnswer: async () => { saves++ } })
  const pending = interactions.onQuestion(question('stale'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(views.s.question, null)
  assert.deepEqual(await pending, { invalidated: true })
  assert.equal(saves, 0)
})

test('stale queued preparation removes only its own request', async () => {
  const { interactions, views } = fixture({ prepareQuestionAnswer: request => request.requestId === 'stale' ? Promise.reject(staleConfirmation()) : undefined })
  const first = interactions.onQuestion(question('first'))
  const stale = interactions.onQuestion(question('stale'))
  const next = interactions.onQuestion(question('next'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await stale, { invalidated: true })
  assert.equal(views.s.question?.requestId, 'first')
  interactions.dismissQuestion('s'); await first
  assert.equal(views.s.question?.requestId, 'next')
  interactions.dismissQuestion('s'); await next
})

test('stale save invalidates through durable RPC without returning the old answer', async () => {
  const calls: any[] = []
  const { interactions, views } = fixture({ prepareQuestionAnswer: async request => ({ questions: request.questions, saveAnswer: async () => { throw staleConfirmation() } }), submitAnswer: async request => { calls.push(request) } })
  const pending = interactions.onQuestion({ ...question('stale'), _meta: { requestId: 'stale', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  await new Promise(resolve => setImmediate(resolve))
  const next = interactions.onQuestion(question('next'))
  await interactions.answerQuestion('s', [{ header: '视频确认', question: '验收片段3？', selected: ['确认采用并继续'] }])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].response, { invalidated: true })
  assert.deepEqual(await pending, { cancelled: true, _meta: { abandoned: true } })
  assert.equal(views.s.question?.requestId, 'next')
  interactions.cancelAll('s', true); await next
})

test('failed invalidation retries only invalidation with the same durable ID', async () => {
  const calls: any[] = []
  let fail = true
  const { interactions, views } = fixture({ prepareQuestionAnswer: async () => { throw staleConfirmation() }, submitAnswer: async request => { calls.push(request); if (fail) throw new Error('network_failed') } })
  const pending = interactions.onQuestion({ ...question('stale'), _meta: { requestId: 'stale', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(views.s.question?.error, 'network_failed')
  assert.deepEqual(views.s.question?.questions, [])
  await interactions.answerQuestion('s', [])
  fail = false
  interactions.dismissQuestion('s')
  views.s.question?.retry?.()
  await new Promise(resolve => setImmediate(resolve))
  await pending
  assert.equal(calls.length, 2)
  assert.equal(calls[0].answerId, calls[1].answerId)
  assert.deepEqual(calls.map(call => call.response), [{ invalidated: true }, { invalidated: true }])
  assert.equal(views.s.question, null)
})

test('late stale save failure cannot cancel the next question', async () => {
  let reject!: (error: Error) => void
  const { interactions, views } = fixture({ beforeQuestionAnswer: () => new Promise((_, fail) => { reject = fail }) })
  const first = interactions.onQuestion(question('first'))
  const saving = interactions.answerQuestion('s', [])
  interactions.onRequestCancelled({ sessionId: 's', requestId: 'first', reason: 'answered_elsewhere' })
  await first
  const next = interactions.onQuestion(question('next'))
  reject(staleConfirmation()); await saving
  assert.equal(views.s.question?.requestId, 'next')
  interactions.dismissQuestion('s'); await next
})

test('cancelled preparation cannot resurrect an old card or overwrite the next question', async () => {
  let ready!: (value: { questions: QuestionRequest['questions']; saveAnswer(answers: unknown): Promise<void> }) => void
  const { interactions, views } = fixture({ prepareQuestionAnswer: request => request.requestId === 'first' ? new Promise(resolve => { ready = resolve }) : undefined })
  const first = interactions.onQuestion(question('first')), next = interactions.onQuestion(question('next'))
  interactions.onRequestCancelled({ sessionId: 's', requestId: 'first', reason: 'answered_elsewhere' })
  await first
  ready({ questions: [], saveAnswer: async () => { throw new Error('不能保存已撤回的确认') } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(views.s.question?.requestId, 'next')
  assert.deepEqual(views.s.question?.questions, question('next').questions)
  interactions.cancelAll('s', true); await next
})

test('new requests wait behind the current approval instead of cancelling it', async () => {
  const f = fixture()
  const first = f.interactions.onPermission(permission('first'))
  const second = f.interactions.onPermission(permission('second'))
  const third = f.interactions.onQuestion({ sessionId: 's', requestId: 'question', questions: [] })
  assert.equal(f.views.s.ask?.toolCall.toolCallId, 'first')
  let secondAnswered = false
  void second.then(() => { secondAnswered = true })
  await f.interactions.answer('s', 'allow')
  assert.deepEqual(await first, { outcome: { outcome: 'selected', optionId: 'allow' } })
  assert.equal(secondAnswered, false)
  assert.equal(f.views.s.ask?.toolCall.toolCallId, 'second')
  await f.interactions.answer('s', 'reject')
  assert.deepEqual(await second, { outcome: { outcome: 'selected', optionId: 'reject' } })
  assert.equal(f.views.s.question?.requestId, 'question')
  f.interactions.dismissQuestion('s')
  assert.deepEqual(await third, { cancelled: true })
})

test('a cancellation removes queued requests and leaves the current request intact', async () => {
  const f = fixture()
  const first = f.interactions.onPermission(permission('first'))
  const second = f.interactions.onPermission(permission('second'))
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'second', reason: 'answered_elsewhere' })
  assert.deepEqual(await second, { outcome: { outcome: 'cancelled' } })
  assert.equal(f.views.s.ask?.toolCall.toolCallId, 'first')
  await f.interactions.answer('s', 'allow')
  await first
  assert.equal(f.views.s.ask, null)
})

test('disconnect abandons all deliveries without expressing a user decision', async () => {
  const f = fixture()
  const first = f.interactions.onPermission(permission('first'))
  const second = f.interactions.onQuestion({ sessionId: 's', requestId: 'question', questions: [] })
  f.interactions.cancelAll('s', true)
  assert.deepEqual(await first, { outcome: { outcome: 'cancelled' }, _meta: { abandoned: true } })
  assert.deepEqual(await second, { cancelled: true, _meta: { abandoned: true } })
  assert.equal(f.views.s.ask, null)
  assert.equal(f.views.s.question, null)
})

test('versioned approval submits once through the durable request and ignores an old cancellation', async () => {
  const calls: unknown[] = []
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const f = fixture({ submitAnswer: async request => { calls.push(request); await pending } })
  const version = randomUUID()
  const response = f.interactions.onPermission({ ...permission('tool'), _meta: { requestId: 'request', interactionVersion: version, answerMethod: '_monkeyai/session/interaction/answer' } })
  const submitted = f.interactions.answer('s', 'allow')
  assert.equal(f.interactions.answer('s', 'reject'), submitted)
  assert.equal(calls.length, 1)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'request', toolCallId: 'tool', interactionVersion: randomUUID(), reason: 'answered_elsewhere' })
  assert.ok(f.views.s.ask)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'request', toolCallId: 'tool', interactionVersion: version, reason: 'answered_elsewhere' })
  assert.equal(f.views.s.ask, null)
  await response
  const next = f.interactions.onPermission(permission('next'))
  finish()
  await submitted
  assert.equal((f.views.s as SessionView).ask?.toolCall.toolCallId, 'next', 'late acknowledgement must not remove the next prompt')
  await f.interactions.answer('s', 'allow')
  await next
})
