/**
 * [INPUT]: 制作记录、窗口语言、画布实体与隔离的执行端请求。
 * [OUTPUT]: 核对可信确认、保存回执、失效原因与自定义片长的单位换算，保留原始对话。
 * [POS]: 桌面制作问答保存边界回归；历史任务维持原有授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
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

test('explicit localized durations reach old design devices in seconds without rewriting the user’s reply', async () => {
  const cases = [
    ['zh-CN', '１分３０秒', '90 s'], ['zh-TW', '1 分鐘 30 秒', '90 s'],
    ['en-US', '1 minute and 30 seconds', '90 s'], ['ja-JP', '１分３０秒間', '90 s'], ['ko-KR', '1분 30초', '90 s'],
    ['es-419', '1 minuto y 30 segundos', '90 s'], ['fr-FR', '1,5 minute', '90 s'],
    ['de-DE', '1 Minute und 49,3 Sekunden', '109.3 s'], ['ru-RU', '1 минута и 30 секунд', '90 s'],
    ['ar', '١ دقيقة و٤٩٫٣ ثانية', '109.3 s'], ['ar', '٩٠ ثانية', '90 s'],
    ['en-US', '1,234 seconds', '1234 s'], ['fr-FR', '1,234 s', '1.234 s'],
    ['fr-FR', '1 234,5 secondes', '1234.5 s'], ['ar', '١٬٢٣٤٫٥ ثانية', '1234.5 s'],
    ['de-DE', '1.500 s', '1500 s'], ['de-DE', '12.345 min', '12345 min 0 s'],
    ['de-DE', '1.200 min 30', '72030 s'], ['en-US', '1,23,456 sec', '1,23,456 sec'],
    ['fr-FR', '1 minute si on coupe la fin', '1 minute si on coupe la fin'],
    ['ar', '٩٠ ثانية إذا حذفنا الحوار', '٩٠ ثانية إذا حذفنا الحوار'],
    ['de-DE', '2000 Minuten', '2000 Minuten'], ['ko-KR', '0초', '0초'],
  ] as const
  for (const [language, input, expected] of cases) {
    const doc = pendingDocument()
    const calls: any[] = []
    const loader = createSourceLoader({
      '@/services/design': { designCall: async (tool: string, args: unknown) => { calls.push(args); return { document: tool === 'canvas_production' ? confirmed(doc) : doc } } },
      i18next: { language },
    })
    const store = loader.load(loader.source('entities/design-canvas/store.ts')).useDesignCanvas
    const answers = [{ header: question.header, question: question.question, selected: [input], custom: true }]
    await store.getState().answerProductionQuestion('s', [question], answers)
    assert.equal(calls[1].answers[0].selected[0], expected, language + ' ' + input)
    assert.deepEqual(answers[0]!.selected, [input])
  }
})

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
  const pending = store.getState().production('s', { root_id: 'root', action: 'set_duration', expected_revision: 0 })
  store.getState().changed({ sessionId: 's', operation: { type: 'node.update', nodeId: 'root', patch: { type: 'text', production: root(2).production } }, document: documentOf(2) })
  release()
  const result = await pending
  assert.equal(result.nodes[0].production.revision, 2)
  assert.deepEqual(calls, [['canvas_production', { sessionId: 's', root_id: 'root', action: 'set_duration', expected_revision: 0 }]])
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
  const pending = store.getState().production('s', { root_id: 'root', action: 'create_storyboards' })
  store.getState().reset()
  release()
  await assert.rejects(pending, { message: 'production_session_expired' })
  assert.equal(store.getState().documents.s, undefined)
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
  return { document, root }
}

const question = { header: '目标片长', question: '当前制作的片长？', multiSelect: false, options: [{ label: '60 秒', description: '整片' }, { label: '120 秒', description: '整片' }] }
const nativeAnswers = [{ header: question.header, question: question.question, selected: ['120 秒'] }]
function pendingDocument() {
  const document = documentOf(1)
  const node = document.nodes[0] as TextCanvasNode
  node.production!.confirmation = { id: 'native-question', kind: 'duration', revision: 1, fingerprint: 'a'.repeat(64), questions: [question] }
  return document
}

for (const kind of ['payment', 'video_settings', 'image_review', 'segment_start', 'segment_revision'] as const) test(`a persisted retired ${kind} cannot be displayed or answered as executable consent`, async () => {
  const document = pendingDocument(), root = document.nodes[0] as TextCanvasNode
  root.production!.kind = 'video'
  root.production!.confirmation!.kind = kind
  const calls: string[] = []
  const store = setup(async tool => { calls.push(tool); return { document } })
  store.setState({ documents: { s: document } })
  await assert.rejects(store.getState().prepareProductionQuestion('s', [question]), { message: 'production_confirmation_changed', code: 'production_confirmation_changed' })
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], nativeAnswers), { message: 'production_confirmation_retired', code: 'production_confirmation_changed' })
  assert.ok(calls.every(tool => tool === 'canvas_get'))
  assert.equal(root.production!.confirmation!.kind, kind)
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
  await assert.rejects(store.getState().answerProductionQuestion('s', [{ ...question, question: 'Agent自行改写的口头确认' }], nativeAnswers), { message: 'production_confirmation_changed', code: 'production_confirmation_changed' })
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
  await assert.rejects(prepared.saveAnswer(nativeAnswers), { message: 'production_confirmation_changed', code: 'production_confirmation_changed' })
  assert.equal(calls.filter(([tool]) => tool === 'canvas_production').length, 0)
})

test('a successful transport response without committed confirmation state is not accepted as a saved answer', async () => {
  const document = pendingDocument()
  const store = setup(async () => ({ document }))
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], nativeAnswers), { message: 'production_answer_unverified' })
})

test('分镜答复区分已过期的问题、可修正的回答和带原始详情的提交失败', async () => {
  const document = pendingDocument()
  const { friendlyError } = await import('../src/shared/errors.ts')
  const t = (key: string, values?: Record<string, unknown>) => values?.reason ? key + ' ' + values.reason : key
  for (const reason of ['production_revision_conflict', 'production_confirmation_changed', 'invalid_production_answer', 'upstream disk error (EIO)']) {
    const cause = new Error(reason)
    const store = setup(async tool => {
      if (tool === 'canvas_production') throw cause
      return { document }
    })
    const prepared = await store.getState().prepareProductionQuestion('s', [question])
    await assert.rejects(prepared.saveAnswer(nativeAnswers), (error: Error & { code?: string }) => {
      if (reason === 'invalid_production_answer') {
        assert.equal(error.code, undefined)
        assert.equal(friendlyError(error, t), 'whiteboard.review.invalidAnswer')
      } else if (reason === 'upstream disk error (EIO)') {
        assert.equal(error.cause, cause)
        assert.equal(friendlyError(error, t), 'whiteboard.review.saveFailed upstream disk error (EIO)')
      } else {
        assert.equal(error.code, 'production_confirmation_changed')
        assert.equal(friendlyError(error, t), 'whiteboard.review.changed')
      }
      return true
    })
  }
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
  await assert.rejects(stale, { message: 'production_session_expired' })
})

test('ambiguous or stale account confirmations never pick a different production implicitly', async () => {
  const document = pendingDocument()
  document.nodes.push({ ...structuredClone(document.nodes[0] as TextCanvasNode), id: 'other-root' })
  let writes = 0
  const store = setup(async (tool) => { if (tool === 'canvas_production') writes++; return { document } })
  await assert.rejects(store.getState().answerProductionQuestion('s', [question], nativeAnswers), { message: 'production_confirmation_ambiguous' })
  assert.equal(writes, 0)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const next = setup(async () => { await held; return { document: pendingDocument() } })
  const saving = next.getState().answerProductionQuestion('s', [question], nativeAnswers)
  next.getState().reset(); release()
  await assert.rejects(saving, { message: 'production_session_expired' })
  assert.equal(next.getState().documents.s, undefined)
})
