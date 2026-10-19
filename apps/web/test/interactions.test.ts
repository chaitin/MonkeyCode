/**
 * [INPUT]: 依赖真实交互协调器与最小会话视图。
 * [OUTPUT]: 验证请求排队、来源绑定、先落盘再回传、同ID幂等重试，以及撤回、断线放弃和迟到隔离。
 * [POS]: 多端审批的界面语义回归；自动关闭不能生成用户答案。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import type { SessionView } from '../src/features/sessions/types'
import type { InteractionOptions } from '../src/features/sessions/interactions'
import { randomUUID } from 'node:crypto'

function fixture(extra: Partial<InteractionOptions> = {}) {
  const views: Record<string, SessionView> = {}
  let id = 0
  const interactions = createInteractions({ views: () => views, ensureView: key => { views[key] ??= { id: key, ask: null, question: null } as SessionView }, patchView: (key, change) => { if (views[key]) views[key] = change(views[key]) }, setStatus: (key, status) => { views[key].status = status }, syncRequest() {}, nextId: prefix => prefix + (++id), ...extra })
  return { interactions, views }
}
const permission = (toolCallId: string) => ({ sessionId: 's', toolCall: { toolCallId }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' as const }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const }] })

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
  saved()
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(calls, ['save', 'rpc'])
  assert.equal(f.views.s.question?.requestId, 'production')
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
  failSave = false
  await assert.rejects(f.interactions.answerQuestion('s', []), /rpc_failed/)
  assert.equal(f.views.s.question?.requestId, 'production')
  failRpc = false
  await f.interactions.answerQuestion('s', [])
  await response
  assert.equal(f.views.s.question, null)
})

test('question identity binds at delivery and a failed RPC retries only the committed answer with the same answer ID', async () => {
  const calls: any[] = []
  let bound = 'original', saved = 0, fail = true
  const f = fixture({
    prepareQuestionAnswer: () => {
      const identity = bound
      return async () => { assert.equal(identity, 'original'); saved++ }
    },
    submitAnswer: async request => { calls.push(request); if (fail) throw new Error('ack_lost') },
  })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'production', questions: [], _meta: { requestId: 'production', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  bound = 'replacement'
  const answers = [{ header: '本段起始方式', question: '如何开始？', selected: ['不使用首帧，直接生成视频'] }]
  await assert.rejects(f.interactions.answerQuestion('s', answers), /ack_lost/)
  assert.equal(saved, 1)
  assert.equal(f.views.s.question?.requestId, 'production')
  await assert.rejects(f.interactions.answerQuestion('s', [{ ...answers[0], selected: ['生成新首帧'] }]), /确认已保存，不能更换答案/)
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
  f.interactions.dismissQuestion('s'); await next
})

test('new requests wait behind the current approval instead of cancelling it', async () => {
  const f = fixture()
  const first = f.interactions.onPermission(permission('first'))
  const second = f.interactions.onPermission(permission('second'))
  const third = f.interactions.onQuestion({ sessionId: 's', requestId: 'question', questions: [] })
  assert.equal(f.views.s.ask?.toolCall.toolCallId, 'first')
  let secondAnswered = false
  void second.then(() => { secondAnswered = true })
  f.interactions.answer('s', 'allow')
  assert.deepEqual(await first, { outcome: { outcome: 'selected', optionId: 'allow' } })
  assert.equal(secondAnswered, false)
  assert.equal(f.views.s.ask?.toolCall.toolCallId, 'second')
  f.interactions.answer('s', 'reject')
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
  f.interactions.answer('s', 'allow')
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
  f.interactions.answer('s', 'allow')
  f.interactions.answer('s', 'reject')
  assert.equal(calls.length, 1)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'request', toolCallId: 'tool', interactionVersion: randomUUID(), reason: 'answered_elsewhere' })
  assert.ok(f.views.s.ask)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'request', toolCallId: 'tool', interactionVersion: version, reason: 'answered_elsewhere' })
  assert.equal(f.views.s.ask, null)
  await response
  const next = f.interactions.onPermission(permission('next'))
  finish()
  await Promise.resolve(); await Promise.resolve()
  assert.equal((f.views.s as SessionView).ask?.toolCall.toolCallId, 'next', 'late acknowledgement must not remove the next prompt')
  f.interactions.answer('s', 'allow')
  await next
})
