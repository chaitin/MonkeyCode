import assert from 'node:assert/strict'
import test from 'node:test'
import { productionVideoInput, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const root = (revision: number): TextCanvasNode => ({ id: 'root', type: 'text', content: '原文', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision, kind: 'storyboard', sealed: true, jobs: [{ inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'completed', dependsOn: [] }] } })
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

test('custom duration feedback is submitted verbatim, including the old duration, new target and editing requirements', async () => {
  const question = { header: '目标片长', question: '建议整片180秒，是否采用？', multiSelect: false, options: [{ label: '180 秒', description: '推荐时长' }, { label: '暂不确认', description: '继续讨论' }] }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'duration', kind: 'duration', revision: 1, fingerprint: 'a'.repeat(64), questions: [question] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  store.setState({ documents: { s: document } })
  const prepared = await store.getState().prepareProductionQuestion('s', [question])
  const answers = [{ header: question.header, question: question.question, selected: ['180秒太长了，我想缩短到60秒，保留反转和关键对白。'], custom: true }]
  await prepared.saveAnswer(answers)
  const submissions = calls.filter(([tool]) => tool === 'canvas_production')
  assert.equal(submissions.length, 1)
  assert.deepEqual(submissions[0][1].answers, answers, '不截取成数字、不丢弃用户附加要求')
  assert.equal((store.getState().documents.s.nodes[0] as TextCanvasNode).production!.confirmation, undefined)
})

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

test('rewritten video setting wording is restored from the unique Host question before the real answer is saved', async () => {
  const question = { header: '画面比例', question: '「文本容器」\n视频采用哪种画面比例？\n固定参数：输出分辨率=720P', multiSelect: false, options: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].map(label => ({ label, description: label })) }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'video-settings', kind: 'video_settings', revision: 1, fingerprint: 'a'.repeat(64), questions: [question] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  store.setState({ documents: { s: document } })
  const rewritten = { ...question, question: '确认采用16:9画面比例？' }
  const prepared = await store.getState().prepareProductionQuestion('s', [rewritten])
  assert.deepEqual(prepared.questions, [question], '必须先展示Host完整原题，而非直接接受改写题目')
  assert.equal(calls.length, 1, '恢复题目不代表替用户保存答案')
  const answers = [{ header: question.header, question: question.question, selected: ['16:9'] }]
  await prepared.saveAnswer(answers)
  assert.equal(calls.at(-1)[1].confirmation_id, 'video-settings')
  assert.deepEqual(calls.at(-1)[1].answers, answers)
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

for (const reason of ['production_segment_start_changed', 'production_video_capabilities_changed']) test(`start confirmation explains its actual invalidation reason: ${reason}`, async () => {
  const question = { header: '本段起始方式', question: '片段08如何开始？', multiSelect: false, options: [{ label: '使用上一段实际尾帧', description: '实际剪辑出点' }, { label: '暂不决定', description: '' }] }
  const document = documentOf(1), node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'tail-question', kind: 'segment_start', revision: 1, fingerprint: 'a'.repeat(64), questions: [question], jobIds: ['video-08'] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); if (tool === 'canvas_production') throw new Error(reason); return { document } })
  store.setState({ documents: { s: document } })
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], [{ header: question.header, question: question.question, selected: ['使用上一段实际尾帧'] }]), (error: Error & { code?: string }) => {
    if (reason === 'production_segment_start_changed') {
      assert.match(error.message, /起始选项或待生成内容已更新/)
      assert.doesNotMatch(error.message, /模型或能力已变化/)
      assert.equal(error.code, 'production_confirmation_changed')
    } else assert.match(error.message, /模型或能力已变化/)
    return true
  })
  assert.equal(calls.length, 2, '失败后不得自动重试、重签授权或调用生成')
  assert.equal(store.getState().documents.s.nodes[0].production.revision, 1)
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

test('revision approval binds trusted actual in-point captures and blocks stale media before the Host write', async () => {
  const { document, root, input } = videoDocument()
  const q = { header: '片段修订', question: '改本段并保留其他片段？', multiSelect: false, options: [{ label: '确认修订方案', description: '只建立新版本' }, { label: '需要调整方案', description: '不生成' }] }
  const frame = { side: 'first' as const, jobId: 'video-job', input, captureMs: input.members[0]!.sourceStartMs }
  root.production!.confirmation = { ...root.production!.confirmation!, kind: 'segment_revision', questions: [q], revisionPlan: { targetJobId: 'video-job', instructions: '改机位，不改变镜长', first: { kind: 'current_start' }, last: { kind: 'none' }, settings: { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '4:3', resolution: '720p' }, durationSeconds: 4 }, revisionFrames: [frame] }
  const calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  store.setState({ documents: { s: document } })
  const answers = [{ header: q.header, question: q.question, selected: [q.options[0]!.label] }]
  await assert.rejects(store.getState().answerProductionQuestion('s', [q], answers), /实际入点帧尚未就绪/)
  store.getState().cacheProductionRevisionFrames('s', root.production!.confirmation.id, [{ frame: { ...frame, captureMs: frame.captureMs + 1 }, data_url: 'data:image/png;base64,wrong-time' }])
  await assert.rejects(store.getState().answerProductionQuestion('s', [q], answers), /实际入点帧尚未就绪/)
  store.getState().cacheProductionRevisionFrames('s', root.production!.confirmation.id, [{ frame, data_url: 'data:image/png;base64,actual-frame' }])
  const video = document.nodes.find(node => node.type === 'video')!
  if (video.type !== 'video') throw new Error('fixture')
  const source = video.source; video.source = 'assets/videos/changed.mp4'
  await assert.rejects(store.getState().answerProductionQuestion('s', [q], answers), /素材已变化/)
  assert.equal(calls.filter(([tool]) => tool === 'canvas_production').length, 0)
  video.source = source
  await store.getState().answerProductionQuestion('s', [q], answers)
  assert.deepEqual(calls.at(-1), ['canvas_production', { sessionId: 's', root_id: root.id, action: 'answer_confirmation', confirmation_id: 'native-question', expected_revision: 1, answers, revision_frames: [{ side: 'first', frame, data_url: 'data:image/png;base64,actual-frame' }] }])
})

test('custom revision feedback matching the approval label does not require a captured frame', async () => {
  const { document, root, input } = videoDocument()
  const q = { header: '片段修订', question: '是否确认修订方案？', multiSelect: false, options: [{ label: '确认修订方案', description: '建立新版本' }, { label: '需要调整方案', description: '不生成' }] }
  root.production!.confirmation = { ...root.production!.confirmation!, kind: 'segment_revision', questions: [q], revisionFrames: [{ side: 'first', jobId: 'video-job', input, captureMs: input.members[0]!.sourceStartMs }] }
  const calls: any[] = [], store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(document) : document } })
  const answers = [{ header: q.header, question: q.question, selected: [q.options[0]!.label], custom: true }]
  await store.getState().answerProductionQuestion('s', [q], answers)
  const request = calls.find(([tool]) => tool === 'canvas_production')[1]
  assert.deepEqual(request.answers, answers)
  assert.equal(request.revision_frames, undefined)
})

test('archived production requests do not become freely retryable video tasks when the canvas reopens', () => {
  const { document, root } = videoDocument(), old = structuredClone(root.production!.jobs[0]!)
  old.nodeId = 'archived'; old.status = 'failed'; old.submitted = { kind: 'video', nodeId: old.nodeId, model: 'video-model', prompt: '旧请求', mode: 'image_to_video', references: [{ role: 'first_frame', source_path: 'assets/images/old.png' }], parameters: { duration_seconds: 4 } }
  root.production!.revisions = [{ baseJobs: [old] } as any]
  document.nodes.push({ id: old.nodeId, type: 'video', empty: true, x: 0, y: 0, width: 400, height: 300, zIndex: 1 })
  const calls: unknown[] = [], store = setup(async (...args) => { calls.push(args); throw new Error('must_not_query') })
  store.setState({ documents: { s: document } })
  store.getState().restoreGenerations('s', [{ request: old.submitted, status: 'failed', resumable: true, error: 'media_video_generation_timeout:task_id=old-provider-id' }])
  assert.deepEqual(calls, [])
  assert.equal(store.getState().videoGenerationTasks.s?.archived, undefined)
})

function videoDocument() {
  const document = pendingDocument(), root = document.nodes[0] as TextCanvasNode
  root.production!.jobs = [{ id: 'video-job', kind: 'video', title: '视频', nodeId: 'video-node', status: 'completed', dependsOn: [], members: [{ shotId: 'shot', sourceStartMs: 0, sourceEndMs: 2000 }] }]
  document.nodes.push({ id: 'video-node', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 4000, width: 400, height: 300, x: 0, y: 0, zIndex: 0 })
  return { document, root, input: productionVideoInput(root.production!, root.production!.jobs[0]!, document.nodes)! }
}

function imageReviewDocument() {
  const document = pendingDocument(), root = document.nodes[0] as TextCanvasNode
  const q = { ...question, header: '画面确认', question: '确认实际开场图？', options: [{ label: '采用并生成本段视频', description: '采用图片并生成视频' }, { label: '只采用，暂不生成', description: '只保存验收' }, { label: '需要修改', description: '保留原图' }] }
  root.production!.confirmation = { ...root.production!.confirmation!, kind: 'image_review', questions: [q], jobIds: ['image-job'] }
  root.production!.jobs = [{ id: 'image-job', kind: 'image', title: '开场图', nodeId: 'image-node', status: 'completed', dependsOn: [] }]
  document.nodes.push({ id: 'image-node', type: 'image', source: 'assets/images/actual.png', width: 400, height: 300, x: 0, y: 0, zIndex: 0 })
  return { document, root, q }
}

for (const label of ['采用并生成本段视频', '只采用，暂不生成']) test(`image adoption requires the displayed confirmation: ${label}`, async () => {
  const f = imageReviewDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(f.document) : f.document } })
  const answers = [{ header: f.q.header, question: f.q.question, selected: [label] }]
  await assert.rejects(store.getState().answerProductionQuestion('s', [f.q], answers), /实际验收图片尚未就绪/)
  assert.equal(calls.filter(([tool]) => tool === 'canvas_production').length, 0)
  store.setState({ documents: { s: f.document } })
  await store.getState().answerProductionQuestion('s', [f.q], answers)
  const saved = calls.find(([tool]) => tool === 'canvas_production')[1]
  assert.deepEqual(saved.answers, answers)
  assert.equal(saved.review_frame, undefined)
})

test('image refusal does not require image adoption or a screenshot', async () => {
  const f = imageReviewDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(f.document) : f.document } })
  await store.getState().answerProductionQuestion('s', [f.q], [{ header: f.q.header, question: f.q.question, selected: ['需要修改'] }])
  assert.equal(calls.find(([tool]) => tool === 'canvas_production')[1].review_frame, undefined)
})

for (const selected of ['需要修改啊，前面片段里都是中午的阳光了，你这个还是清晨', '采用并生成本段视频', '只采用，暂不生成']) test(`custom image feedback keeps its text and custom marker without adopting the image: ${selected}`, async () => {
  const f = imageReviewDocument(), calls: any[] = []
  const store = setup(async (tool, args) => { calls.push([tool, args]); return { document: tool === 'canvas_production' ? confirmed(f.document) : f.document } })
  const answers = [{ header: f.q.header, question: f.q.question, selected: [selected], custom: true }]
  await store.getState().answerProductionQuestion('s', [f.q], answers)
  assert.deepEqual(calls.at(-1), ['canvas_production', { sessionId: 's', root_id: f.root.id, action: 'answer_confirmation', confirmation_id: f.root.production!.confirmation!.id, expected_revision: 1, answers }])
  assert.equal(store.getState().documents.s.nodes[0].production.confirmation, undefined)
})

test('rewritten image option descriptions and order are restored before display, and refusal saves the exact Host confirmation', async () => {
  const calls: any[] = [], store = setup(async (tool, args) => {
    calls.push({ tool, args })
    return { document: tool === 'canvas_get' ? review.document : confirmed(review.document) }
  })
  const review = imageReviewDocument()
  review.q.options[0]!.description = '采用此视频及实际剪辑尾帧后才推进'
  review.q.options[1]!.description = '保留原片，重拍另行确认'
  const actual = { ...review.q, options: [...review.q.options].reverse().map(option => ({ ...option, description: 'Agent改写的建议，不可当成原确认' })) }
  const before = structuredClone(actual)
  const prepared = await store.getState().prepareProductionQuestion('s', [actual])
  assert.deepEqual(prepared.questions, [review.q], '不是放宽提交校验，必须先展示Host原文和顺序')
  assert.deepEqual(actual, before)
  assert.deepEqual(store.getState().documents.s, review.document, '先同步真实视频与确认，验收预览才能关联')
  assert.deepEqual(calls.map(call => call.tool), ['canvas_get'], '准备问答不能表达任何用户决定')
  const answer = [{ header: review.q.header, question: review.q.question, selected: ['需要修改'] }]
  await prepared.saveAnswer(answer)
  assert.equal(calls.at(-1)!.args.confirmation_id, 'native-question')
  assert.deepEqual(calls.at(-1)!.args.answers, answer)
  assert.equal(calls.at(-1)!.args.review_frame, undefined, '要求修改不依赖截帧，也不会误采用视频')
})

test('preparation rejects altered image scope, labels and ambiguous sources before exposing answer controls', async () => {
  const calls: any[] = [], review = imageReviewDocument()
  const store = setup(async (tool, args) => { calls.push({ tool, args }); return { document: review.document } })
  const variants = [
    { ...review.q, question: `${review.q.question} 同时重做后续片段。` },
    { ...review.q, options: review.q.options.map((option, index) => index ? option : { ...option, label: '确认重做全部视频' }) },
    { ...review.q, options: [review.q.options[0]!, review.q.options[0]!] },
  ]
  for (const question of variants) await assert.rejects(store.getState().prepareProductionQuestion('s', [question]), (error: any) => error.code === 'production_confirmation_changed')
  review.document.nodes.push({ ...structuredClone(review.root), id: 'other-root' })
  await assert.rejects(store.getState().prepareProductionQuestion('s', [review.q]), /来源不唯一/)
  assert.ok(calls.every(call => call.tool === 'canvas_get'))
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
  const prepared = await store.getState().prepareProductionQuestion('s', [question])
  await new Promise(resolve => setImmediate(resolve))
  document = structuredClone(document)
  const node = document.nodes[0] as TextCanvasNode
  if (change === 'removed') delete node.production!.confirmation
  else if (change === 'reissued') node.production!.confirmation!.id = 'new-confirmation'
  else node.id = 'different-root'
  store.setState({ documents: { s: document } })
  await assert.rejects(prepared.saveAnswer(nativeAnswers), /确认已变化.*尚未保存/)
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
  const prepared = await store.getState().prepareProductionQuestion('s', [question])
  await prepared.saveAnswer(nativeAnswers)
  assert.deepEqual(calls.map(([tool]) => tool), ['canvas_get', 'canvas_get', 'canvas_production'])
  const stale = store.getState().prepareProductionQuestion('s', [question])
  store.getState().reset()
  await assert.rejects(stale, /制作操作已失效/)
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
