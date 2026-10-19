import assert from 'node:assert/strict'
import test from 'node:test'
import { productionVideoInput, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const root = (revision: number): TextCanvasNode => ({ id: 'root', type: 'text', content: '原文', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, production: { version: 1, revision, stage: 'script', sealed: true, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'pending', dependsOn: [] }] } })
const documentOf = (revision: number): CanvasDocument => ({ id: 'canvas', schemaVersion: 1, title: '制作', nodes: [root(revision)], createdAt: 1, updatedAt: 100 })
function confirmed(document: CanvasDocument): CanvasDocument {
  const saved = structuredClone(document)
  for (const node of saved.nodes) if (node.type === 'text' && node.production?.confirmation) {
    node.production.revision++
    delete node.production.confirmation
  }
  return saved
}
function setup(call: (...args: any[]) => Promise<unknown>) {
  const loader = createSourceLoader({ '@/services/design': { designCall: call, DESIGN_MEDIA_TIMEOUT_MS: 600000 } })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  useDesignCanvas.setState({ documents: { s: documentOf(0) }, selected: { s: { nodeIds: ['root'], focusedNodeId: 'root' } } })
  return useDesignCanvas
}

test('a delayed UI confirmation cannot roll back newer production progress at the same canvas timestamp', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const calls: unknown[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); await held; return { document: documentOf(1) } })
  const pending = store.getState().production('s', { root_id: 'root', action: 'advance', expected_revision: 0 })
  store.getState().changed({ sessionId: 's', operation: { type: 'node.update', nodeId: 'root', patch: { type: 'text', production: root(2).production } }, document: documentOf(2) })
  release()
  const result = await pending
  assert.equal(result.nodes[0].production.revision, 2)
  assert.deepEqual(calls, [['canvas_production', { sessionId: 's', root_id: 'root', action: 'advance', expected_revision: 0 }]])
  assert.deepEqual(store.getState().selected.s, { nodeIds: ['root'], focusedNodeId: 'root' })
  assert.equal(store.getState().past.s, undefined, '付费与制作进度不伪装成可撤销的画布编辑')
})

test('reopening unknown provider tasks does not automatically query, relock nodes or submit new generations', () => {
  const calls: unknown[] = []
  const store = setup(async (...args) => { calls.push(args); throw new Error('unexpected_media_call') })
  const document = documentOf(0)
  document.nodes.push({ id: 'image', type: 'image', source: 'assets/images/blank.png', empty: true, x: 0, y: 0, width: 400, height: 300, zIndex: 1 })
  store.setState({ documents: { s: document } })
  store.getState().restoreGenerations('s', [{ request: { nodeId: 'image', kind: 'image', prompt: '原任务', parameters: { quality: '1K', aspect_ratio: '1:1', count: 1 } }, status: 'failed', resumable: true, error: 'media_generation_unknown:task_id=original' }])
  assert.deepEqual(calls, [])
  assert.equal(store.getState().processing.s?.image, undefined)
  assert.equal(store.getState().generating.s?.image, undefined)
  assert.equal(store.getState().errors.s, 'media_generation_unknown:task_id=original')
})

test('account reset rejects a late production response instead of restoring the old account canvas', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const store = setup(async () => { await held; return { document: documentOf(1) } })
  const pending = store.getState().production('s', { root_id: 'root', action: 'initialize' })
  store.getState().reset()
  release()
  await assert.rejects(pending, /制作操作已失效/)
  assert.equal(store.getState().documents.s, undefined)
})

test('generation content answers are persisted through the native confirmation route', async () => {
  const question = { header: '生成内容', question: '将生成角色图和视频，是否继续？', multiSelect: false, options: [{ label: '确认生成并继续', description: '按清单生成' }, { label: '暂不生成', description: '保留进度' }] }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'generation-question', kind: 'payment', revision: 1, fingerprint: 'a'.repeat(64), questions: [question], jobIds: ['image'] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  const answers = [{ header: question.header, question: question.question, selected: ['确认生成并继续'] }]
  await store.getState().answerProductionQuestion('s', [question], answers)
  assert.equal(calls[1][0], 'canvas_production')
  assert.equal(calls[1][1].action, 'answer_confirmation')
  assert.equal(calls[1][1].confirmation_id, 'generation-question')
  assert.deepEqual(calls[1][1].answers, answers)
})

for (const selected of ['按推荐：生成新首帧', '使用上一段实际尾帧', '不使用首帧，直接生成视频', '暂不决定']) test(`segment start answer is saved before returning: ${selected}`, async () => {
  const question = { header: '本段起始方式', question: '「片段 01」如何开始？', multiSelect: false, options: ['按推荐：生成新首帧', '使用上一段实际尾帧', '不使用首帧，直接生成视频', '暂不决定'].map(label => ({ label, description: label })) }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'start-question', kind: 'segment_start', revision: 1, fingerprint: 'a'.repeat(64), questions: [question], jobIds: ['video-01'] }
  const calls: any[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const store = setup(async (tool, args) => {
    calls.push([tool, args])
    if (tool === 'canvas_production') await held
    return { document: tool === 'canvas_production' ? confirmed(document) : document }
  })
  const answers = [{ header: question.header, question: question.question, selected: [selected] }]
  let returned = false
  const saving = store.getState().answerProductionQuestion('s', [question], answers).then(() => { returned = true })
  await new Promise(resolve => setImmediate(resolve))
  try {
    assert.deepEqual(calls, [
      ['canvas_get', { sessionId: 's' }],
      ['canvas_production', { sessionId: 's', root_id: 'root', action: 'answer_confirmation', confirmation_id: 'start-question', expected_revision: 1, answers }],
    ])
    assert.equal(returned, false, '未落盘前不能将回答返回给 Agent')
  } finally { release(); await saving }
  assert.equal(returned, true)
})

test('a standalone video strategy answer uses the trusted confirmation route', async () => {
  const question = { header: '生成策略', question: '是否精确控制结束画面？', multiSelect: false, options: [{ label: '预先控制结束画面', description: '准备计划尾帧' }, { label: '按实际尾帧逐段续拍', description: '不额外生图' }] }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'strategy-question', kind: 'video_settings', revision: 1, fingerprint: 'a'.repeat(64), questions: [question] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  const answers = [{ header: question.header, question: question.question, selected: ['预先控制结束画面'] }]
  await store.getState().answerProductionQuestion('s', [question], answers)
  assert.deepEqual(calls[1], ['canvas_production', { sessionId: 's', root_id: 'root', action: 'answer_confirmation', confirmation_id: 'strategy-question', expected_revision: 1, answers }])
})

const question = { header: '目标片长', question: '当前制作的片长？', multiSelect: false, options: [{ label: '60 秒', description: '整片' }, { label: '120 秒', description: '整片' }] }
const nativeAnswers = [{ header: question.header, question: question.question, selected: ['120 秒'] }]
function pendingDocument() {
  const document = documentOf(1)
  const node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'native-question', kind: 'duration', revision: 1, fingerprint: 'a'.repeat(64), questions: [question] }
  return document
}

function videoDocument() {
  const document = pendingDocument(), root = document.nodes[0] as TextCanvasNode
  const q = { ...question, header: '视频确认', question: '确认实际视频与尾帧？', options: [{ label: '确认采用并继续', description: '认可实际视频' }, { label: '需要修改', description: '保留原片' }] }
  root.production!.confirmation = { ...root.production!.confirmation!, kind: 'video_review', questions: [q], jobIds: ['video-job'] }
  root.production!.jobs = [{ id: 'video-job', kind: 'video', title: '视频', nodeId: 'video-node', status: 'completed', dependsOn: [], members: [{ shotId: 'shot', sourceStartMs: 0, sourceEndMs: 2000 }] }]
  document.nodes.push({ id: 'video-node', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 4000, width: 400, height: 300, x: 0, y: 0, zIndex: 0 })
  return { document, root, q, input: productionVideoInput(root.production!, root.production!.jobs[0]!, document.nodes)! }
}

test('native video approval requires a cached actual-source tail and includes it only in the trusted UI answer', async () => {
  const f = videoDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(f.document) : f.document } })
  store.setState({ documents: { s: f.document } })
  const answers = [{ header: f.q.header, question: f.q.question, selected: ['确认采用并继续'] }]
  await assert.rejects(store.getState().answerProductionQuestion('s', [f.q], answers), /尾帧尚未就绪/)
  assert.equal(calls.filter(([tool]) => tool === 'canvas_production').length, 0)
  store.getState().cacheProductionVideoFrame('s', { rootId: 'root', confirmationId: 'native-question', jobId: 'video-job', input: f.input, dataUrl: 'data:image/jpeg;base64,actual' })
  await store.getState().answerProductionQuestion('s', [f.q], answers)
  const saved = calls.find(([tool]) => tool === 'canvas_production')[1]
  assert.deepEqual(saved.review_frame, { input: f.input, data_url: 'data:image/jpeg;base64,actual' })
  store.setState({ documents: { s: f.document } })
  await assert.rejects(store.getState().answerProductionQuestion('s', [f.q], answers), /尾帧尚未就绪/, '一次确认后清除缓存，不重复批准')
})

test('video refusal needs no screenshot and stale/cross-account frame caches cannot authorize a video', async () => {
  const f = videoDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(f.document) : f.document } })
  store.setState({ documents: { s: f.document } })
  store.getState().cacheProductionVideoFrame('s', { rootId: 'root', confirmationId: 'native-question', jobId: 'video-job', input: { ...f.input, source: 'assets/videos/wrong.mp4' }, dataUrl: 'data:image/jpeg;base64,wrong' })
  const positive = [{ header: f.q.header, question: f.q.question, selected: ['确认采用并继续'] }]
  await assert.rejects(store.getState().answerProductionQuestion('s', [f.q], positive), /尾帧尚未就绪/)
  await store.getState().answerProductionQuestion('s', [f.q], [{ ...positive[0], selected: ['需要修改'] }])
  assert.equal(calls.find(([tool]) => tool === 'canvas_production')[1].review_frame, undefined)
  store.getState().cacheProductionVideoFrame('s', { rootId: 'root', confirmationId: 'native-question', jobId: 'video-job', input: f.input, dataUrl: 'data:image/jpeg;base64,actual' })
  store.getState().reset(); store.setState({ documents: { s: f.document } })
  await assert.rejects(store.getState().answerProductionQuestion('s', [f.q], positive), /尾帧尚未就绪/)
})

test('native production answers bind the exact Host question and root, and save before returning', async () => {
  const calls: any[] = [], document = pendingDocument()
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  await store.getState().answerProductionQuestion('s', [question], nativeAnswers)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['canvas_get', { sessionId: 's' }])
  assert.deepEqual(calls[1], ['canvas_production', { sessionId: 's', root_id: 'root', action: 'answer_confirmation', confirmation_id: 'native-question', expected_revision: 1, answers: nativeAnswers }])
})

test('ordinary creative answers and altered production questions cannot write duration or authorize fees', async () => {
  const calls: any[] = [], document = pendingDocument()
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  await store.getState().answerProductionQuestion('s', [{ ...question, header: '创作方向' }], nativeAnswers)
  assert.deepEqual(calls, [['canvas_get', { sessionId: 's' }]])
  await assert.rejects(store.getState().answerProductionQuestion('s', [{ ...question, question: 'Agent自行改写的口头确认' }], nativeAnswers), /确认已变化.*尚未保存/)
  assert.deepEqual(calls, [['canvas_get', { sessionId: 's' }], ['canvas_get', { sessionId: 's' }]])
})

for (const change of ['removed', 'reissued', 'other-root']) test(`displayed confirmation cannot silently succeed after it is ${change}`, async () => {
  let document = pendingDocument()
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document } })
  store.setState({ documents: { s: document } })
  const answer = store.getState().prepareProductionQuestion('s', [question])
  await new Promise(resolve => setImmediate(resolve))
  document = structuredClone(document)
  const node = document.nodes[0] as TextCanvasNode
  if (change === 'removed') delete node.production!.confirmation
  else if (change === 'reissued') node.production!.confirmation!.id = 'new-confirmation'
  else node.id = 'different-root'
  store.setState({ documents: { s: document } })
  await assert.rejects(answer(nativeAnswers), /确认已变化.*尚未保存/)
  assert.equal(calls.filter(([tool]) => tool === 'canvas_production').length, 0)
})

test('a successful transport response without committed confirmation state is not accepted as a saved answer', async () => {
  const document = pendingDocument()
  const store = setup(async () => ({ document }))
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], nativeAnswers), /未返回已保存的确认状态/)
})

test('question capture reads an unloaded canvas and account reset invalidates the captured save', async () => {
  const document = pendingDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  store.setState({ documents: {} })
  const answer = store.getState().prepareProductionQuestion('s', [question])
  await answer(nativeAnswers)
  assert.deepEqual(calls.map(([tool]) => tool), ['canvas_get', 'canvas_get', 'canvas_production'])
  const stale = store.getState().prepareProductionQuestion('s', [question])
  store.getState().reset()
  await assert.rejects(stale(nativeAnswers), /制作操作已失效/)
})

test('ambiguous or stale account confirmations never pick a different production implicitly', async () => {
  const document = pendingDocument()
  document.nodes.push({ ...structuredClone(document.nodes[0] as TextCanvasNode), id: 'other-root' })
  let writes = 0
  const store = setup(async (tool) => { if (tool === 'canvas_production') writes++; return { document } })
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], nativeAnswers), /来源不唯一/)
  assert.equal(writes, 0)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const next = setup(async () => { await held; return { document: pendingDocument() } })
  const saving = next.getState().answerProductionQuestion('s', [question], nativeAnswers)
  next.getState().reset(); release()
  await assert.rejects(saving, /制作操作已失效/)
  assert.equal(next.getState().documents.s, undefined)
})
