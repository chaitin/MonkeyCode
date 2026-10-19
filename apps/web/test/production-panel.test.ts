import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

const questions = [{ header: '目标片长', question: '整片时长？', options: [{ label: '60秒', description: '整片' }, { label: '120秒', description: '整片' }], multiSelect: false }]
const answers = [{ header: '目标片长', question: '整片时长？', selected: ['120秒'] }]
function setup(beforeQuestionAnswer?: (request: any, answers: any[]) => Promise<void>) {
  const loader = createSourceLoader({})
  const { createInteractions } = loader.load(loader.source('features/sessions/interactions.ts'))
  const views: Record<string, any> = { s: {} }
  const interactions = createInteractions({ views: () => views, patchView: (id: string, fn: (v: any) => any) => { views[id] = fn(views[id]) }, ensureView: () => {}, setStatus: () => {}, syncRequest: () => {}, nextId: () => 'id', beforeQuestionAnswer })
  return { views, interactions }
}

test('native question saves the actual answer before releasing the same Agent turn', async () => {
  let release!: () => void, saved = false, resumed = false
  const held = new Promise<void>(resolve => { release = resolve })
  const f = setup(async (request, value) => { assert.equal(request.sessionId, 's'); assert.deepEqual(request.questions, questions); assert.deepEqual(value, answers); await held; saved = true })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'q', questions }).then((value: any) => { assert.equal(saved, true); resumed = true; return value })
  const pending = f.interactions.answerQuestion('s', answers)
  assert.equal(resumed, false)
  assert.ok(f.views.s.question)
  release(); await pending
  assert.deepEqual(await response, { answers })
  assert.equal(f.views.s.question, null)
})

test('failed persistence retains the native question and does not tell the Agent it was confirmed', async () => {
  let fail = true, resolved = false, saves = 0
  const f = setup(async () => { saves++; if (fail) throw new Error('production_revision_conflict') })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'q', questions }).then((value: any) => { resolved = true; return value })
  await assert.rejects(f.interactions.answerQuestion('s', answers), /production_revision_conflict/)
  assert.equal(resolved, false)
  assert.ok(f.views.s.question)
  fail = false
  await f.interactions.answerQuestion('s', answers)
  assert.deepEqual(await response, { answers })
  assert.equal(saves, 2)
})

test('double-click joins a single persistence operation and does not duplicate approval', async () => {
  let release!: () => void, saves = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const f = setup(async () => { saves++; await held })
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'q', questions })
  const one = f.interactions.answerQuestion('s', answers), two = f.interactions.answerQuestion('s', answers)
  assert.equal(saves, 1)
  release(); await Promise.all([one, two]); await response
  assert.equal(saves, 1)
})

test('skip never persists or grants consent and cancellation during saving cannot resume a replaced question', async () => {
  let release!: () => void, saves = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const f = setup(async () => { saves++; await held })
  const skipped = f.interactions.onQuestion({ sessionId: 's', requestId: 'skip', questions })
  f.interactions.dismissQuestion('s')
  assert.deepEqual(await skipped, { cancelled: true }); assert.equal(saves, 0)
  const cancelled = f.interactions.onQuestion({ sessionId: 's', requestId: 'old', questions })
  const saving = f.interactions.answerQuestion('s', answers)
  f.interactions.onRequestCancelled({ sessionId: 's', requestId: 'old', reason: 'answered_elsewhere' })
  const next = f.interactions.onQuestion({ sessionId: 's', requestId: 'new', questions })
  release(); await saving
  assert.deepEqual(await cancelled, { cancelled: true })
  assert.equal(f.views.s.question.requestId, 'new')
  f.interactions.dismissQuestion('s'); await next
})

test('ordinary questions retain their existing answer behavior without any production hook', async () => {
  const f = setup()
  const response = f.interactions.onQuestion({ sessionId: 's', requestId: 'ordinary', questions })
  await f.interactions.answerQuestion('s', answers)
  assert.deepEqual(await response, { answers })
})
