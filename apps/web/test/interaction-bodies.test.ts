/**
 * [INPUT]: 依赖实际交互协调器和可控正文读取。
 * [OUTPUT]: 验证加载、重试、排队、先取消后正文及持久回答边界，等待异步回答完成。
 * [POS]: 审批正文生命周期回归；读失败和断线不能成为用户拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createInteractions, type InteractionOptions } from '../src/features/sessions/interactions.ts'
import type { SessionView } from '../src/features/sessions/types'
import type { InteractionBody, InteractionReference } from '@monkeyai/protocol'

const tick = () => new Promise(resolve => setImmediate(resolve))
const reference = (kind: InteractionReference['kind'] = 'permission'): InteractionReference => ({ sessionId: 's', requestId: randomUUID(), interactionVersion: randomUUID(), deliveryId: randomUUID(), kind })
const body = (ref: InteractionReference): InteractionBody => ({ ...ref, params: { sessionId: ref.sessionId, requestId: ref.requestId, toolCall: { toolCallId: 'tool', rawInput: { content: '完整正文' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }], questions: [{ header: 'Question', question: 'Continue?', options: [{ label: 'Yes', description: '' }], multiSelect: false }], _meta: { requestId: ref.requestId, interactionVersion: ref.interactionVersion, answerMethod: '_monkeyai/session/interaction/answer' } } })
function fixture() {
  const views: Record<string, SessionView> = {}, answers: unknown[] = []
  const reads: { reference: InteractionReference; signal: AbortSignal; resolve(value: InteractionBody): void; reject(error: Error): void }[] = []
  let next = 0
  const options: InteractionOptions = { views: () => views, ensureView: id => { views[id] ??= { id, ask: null, question: null } as SessionView }, patchView: (id, update) => { if (views[id]) views[id] = update(views[id]) }, setStatus: (id, status) => { views[id].status = status }, syncRequest() {}, nextId: prefix => prefix + (++next), readInteraction: (reference, signal) => new Promise((resolve, reject) => { reads.push({ reference, signal, resolve, reject }) }), submitAnswer: async answer => { answers.push(answer) } }
  return { interactions: createInteractions(options), views, reads, answers }
}

test('loading cannot answer blindly and the complete body uses the durable answer path', async () => {
  const f = fixture(), ref = reference()
  const response = f.interactions.onReference(ref)
  assert.equal(f.views.s.ask?.loading, true)
  await f.interactions.answer('s', 'allow')
  assert.deepEqual(f.answers, [])
  const full = body(ref), content = '正文👋'.repeat(300_000)
  full.params.toolCall = { toolCallId: 'tool', rawInput: { content } }
  f.reads[0].resolve(full)
  await tick()
  assert.deepEqual(f.views.s.ask?.toolCall.rawInput, { content })
  await f.interactions.answer('s', 'allow')
  const result = await response as { _meta: { abandoned: boolean } }
  assert.equal(result._meta.abandoned, true)
  assert.equal(f.answers.length, 1)
  assert.equal(f.views.s.ask, null)
})

test('body failures stay pending and manual retries coalesce without submitting a decision', async () => {
  const f = fixture(), ref = reference()
  const response = f.interactions.onReference(ref)
  f.reads[0].reject(new Error('network failed'))
  await tick()
  assert.equal(f.views.s.ask?.error, 'network failed')
  assert.equal(f.views.s.ask?.loading, false)
  f.views.s.ask?.retry?.(); f.views.s.ask?.retry?.()
  assert.equal(f.reads.length, 2)
  assert.deepEqual(f.answers, [])
  f.reads[1].resolve(body(ref))
  await tick()
  f.interactions.cancelAll('s', true)
  assert.equal((await response as { _meta: { abandoned: boolean } })._meta.abandoned, true)
})

test('a winning answer elsewhere cancels a load and a late body cannot resurrect the prompt', async () => {
  const f = fixture(), ref = reference()
  const response = f.interactions.onReference(ref)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: ref.requestId, interactionVersion: ref.interactionVersion, toolCallId: 'actual-tool', reason: 'answered_elsewhere' })
  assert.equal(f.reads[0].signal.aborted, true)
  await response
  f.reads[0].resolve(body(ref))
  await tick()
  assert.equal(f.views.s.ask, null)
  const late = await f.interactions.onReference(ref) as { _meta: { abandoned: boolean } }
  assert.equal(late._meta.abandoned, true)
  assert.equal(f.reads.length, 1)
  assert.deepEqual(f.answers, [])
})

test('only the visible interaction reads its body, and disconnect abandons a pending question', async () => {
  const f = fixture(), first = reference(), second = reference('question')
  const a = f.interactions.onReference(first), b = f.interactions.onReference(second)
  assert.equal(f.reads.length, 1)
  f.reads[0].resolve(body(first))
  await tick()
  await f.interactions.answer('s', 'allow')
  await a
  assert.equal(f.reads.length, 2)
  await f.interactions.answerQuestion('s', []); f.interactions.dismissQuestion('s')
  assert.equal(f.answers.length, 1)
  f.interactions.cancelAll('s', true)
  await b
  assert.equal(f.reads[1].signal.aborted, true)
  assert.equal(f.views.s.question, null)
})

test('an interaction that vanished during reading closes without an engine answer', async () => {
  const f = fixture(), ref = reference()
  const response = f.interactions.onReference(ref)
  f.reads[0].reject(new Error('interaction_not_found'))
  await response
  assert.equal(f.views.s.ask, null)
  assert.deepEqual(f.answers, [])
})
