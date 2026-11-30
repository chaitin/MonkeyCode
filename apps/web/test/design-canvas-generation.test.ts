/**
 * [INPUT]: 使用隔离的设计服务、受控进度回调与画布实体状态。
 * [OUTPUT]: 验证生成、失败重试、原任务续查、撤销和会话间隔离。
 * [POS]: 画布生成回归。直接校验任务阶段、等待秒数和供应商原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(generate?: (args: any, options: any) => Promise<any>, read?: () => Promise<any>) {
  const requests: Array<{ tool: string; args: any; options: any }> = []
  let complete!: (result: any) => void
  let fail!: (error: Error) => void
  const pending = new Promise((resolve, reject) => { complete = resolve; fail = reject })
  const loader = createSourceLoader({
    '@/services/design': { DESIGN_MEDIA_TIMEOUT_MS: 600_000, designCall: async (tool: string, args: any, options: any) => {
      requests.push({ tool, args, options })
      if (tool === 'canvas_generate_media' || tool === 'canvas_resume_media') return generate ? generate(args, options) : pending
      if (tool === 'canvas_get' && read) return read()
      return {}
    } },
    '@/shared/errors': { errorMessage: (error: Error) => error.message },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.getState().reset()
  return { useDesignCanvas, requests, complete, fail }
}

test('restoring production videos does not auto-resume or expose a free-generation paid retry', () => {
  for (const resumable of [false, true]) {
    const f = fixture()
    const request = { kind: 'video', nodeId: 'video', model: 'selected', prompt: '原任务', mode: 'text_to_video', references: [], parameters: {} }
    const reason = resumable ? 'media_video_generation_timeout' : 'media_video_generation_failed:拒绝'
    const nodes = [{ id: 'video', type: 'video', empty: true }, { id: 'root', type: 'text', production: { jobs: [{ kind: 'video', nodeId: 'video', status: 'failed', submitted: request, error: reason }] } }]
    f.useDesignCanvas.setState({ documents: { session: { id: 'canvas', nodes, updatedAt: 1 } } })
    f.useDesignCanvas.getState().restoreGenerations('session', [{ request, status: 'failed', resumable, error: reason }])
    assert.deepEqual(f.requests, [])
    assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session?.video, undefined)
    assert.equal(f.useDesignCanvas.getState().processing.session?.video, undefined)
  }
})

test('canvas generation sends the selected model and all parameters directly, isolates concurrent nodes and supports undo', async () => {
  const f = fixture()
  const old = { id: 'video', type: 'video', source: 'old.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, parameters: { model: 'old-model' } }
  const document = { id: 'canvas', nodes: [old], updatedAt: 1 }
  f.useDesignCanvas.setState({ documents: { session: document } })
  const input = { kind: 'video', nodeId: 'video', model: 'selected-model', prompt: '用户原文', mode: 'first_last_to_video', references: [{ role: 'first_frame', source_path: 'first.png' }, { role: 'last_frame', source_path: 'last.png' }], parameters: { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6 } }
  const generating = f.useDesignCanvas.getState().generate('session', input)
  assert.deepEqual({ ...f.requests[0], options: { timeout: f.requests[0].options.timeout } }, { tool: 'canvas_generate_media', args: { sessionId: 'session', ...input }, options: { timeout: 21 * 60_000 } })
  assert.equal(typeof f.requests[0].options.onprogress, 'function')
  assert.equal(f.useDesignCanvas.getState().processing.session.video, true)
  assert.equal(f.useDesignCanvas.getState().generating.session.video, true)
  await assert.rejects(f.useDesignCanvas.getState().generate('session', input), /canvas_generation_in_progress/)
  assert.equal(f.requests.length, 1, '重复提交不会重复扣费')
  const unrelated = { id: 'other', type: 'text', x: 12, y: 34 }
  f.useDesignCanvas.setState({ documents: { session: { ...document, nodes: [old, unrelated] } } })
  const generated = { ...old, source: 'new.mp4', parameters: { model: 'selected-model', resolution: '720p', aspectRatio: 'adaptive', durationSeconds: 6 } }
  f.complete({ document: { ...document, nodes: [generated], updatedAt: 2 }, nodeIds: ['video'] })
  await generating
  const state = f.useDesignCanvas.getState()
  assert.deepEqual(state.documents.session.nodes, [unrelated, generated])
  assert.deepEqual(state.selected.session.nodeIds, ['video'])
  assert.equal(state.processing.session.video, undefined)
  assert.equal(state.generating.session.video, undefined)
  assert.equal(state.videoGenerationTasks.session.video, undefined)
  assert.deepEqual(state.past.session[0].undo.operations, [{ type: 'node.delete', nodeId: 'video' }, { type: 'node.create', node: old }])
  assert.equal(f.requests.some(request => request.tool === 'session/queue'), false)
})

test('generation results from before an account reset cannot restore old canvas state', async () => {
  const f = fixture()
  const node = { id: 'video', type: 'video', empty: true }
  f.useDesignCanvas.setState({ documents: { session: { id: 'canvas', nodes: [node], updatedAt: 1 } } })
  const generating = f.useDesignCanvas.getState().generate('session', { kind: 'video', nodeId: 'video', model: 'selected', prompt: '原文', mode: 'text_to_video', references: [], parameters: {} })
  f.useDesignCanvas.getState().reset()
  f.complete({ document: { id: 'canvas', nodes: [{ ...node, empty: false, source: 'generated.mp4' }], updatedAt: 2 }, nodeIds: ['video'] })
  await generating
  assert.deepEqual(f.useDesignCanvas.getState().documents, {})
  assert.deepEqual(f.useDesignCanvas.getState().past, {})
  assert.deepEqual(f.useDesignCanvas.getState().generating, {})
  assert.deepEqual(f.useDesignCanvas.getState().videoGenerationTasks, {})
})

test('canvas generation failures preserve the original node and release processing', async () => {
  const f = fixture()
  const node = { id: 'image', type: 'image', source: 'original.png' }
  f.useDesignCanvas.setState({ documents: { session: { id: 'canvas', nodes: [node], updatedAt: 1 } } })
  const generating = f.useDesignCanvas.getState().generate('session', { kind: 'image', nodeId: 'image', prompt: '用户原文', parameters: { quality: '2K', aspect_ratio: '9:16', count: 1 } })
  assert.equal(f.requests[0].options.timeout, 600_000)
  assert.equal(f.useDesignCanvas.getState().generating.session.image, true)
  f.fail(new Error('unsupported_media_parameter_value'))
  await assert.rejects(generating, /unsupported_media_parameter_value/)
  assert.deepEqual(f.useDesignCanvas.getState().documents.session.nodes, [node])
  assert.equal(f.useDesignCanvas.getState().processing.session.image, undefined)
  assert.equal(f.useDesignCanvas.getState().generating.session.image, undefined)
  assert.equal(f.useDesignCanvas.getState().past.session, undefined)
})

test('video failure reasons and retry progress are scoped to a container and manual retry reuses the request', async () => {
  const node = { id: 'video', type: 'video', source: 'original.mp4' }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  let calls = 0
  const reason = 'media_video_generation_failed:upstream_error:供应商暂时不可用'
  const f = fixture(async (_args, options) => {
    calls++
    options.onprogress({ message: `正在重试 2/2：${reason}` })
    if (calls === 1) throw new Error(reason)
    return { document: { ...document, nodes: [{ ...node, source: 'generated.mp4' }], updatedAt: 2 }, nodeIds: ['video'] }
  })
  f.useDesignCanvas.setState({ documents: { session: document, other: document } })
  const input = { kind: 'video', nodeId: 'video', model: 'selected', prompt: '用户原文', mode: 'text_to_video', references: [], parameters: { resolution: '720p' } }
  const generating = f.useDesignCanvas.getState().generate('session', input)
  assert.deepEqual(f.useDesignCanvas.getState().videoGenerationTasks.session.video.progress, { kind: 'retryProgress', current: 2, total: 2, reason })
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.other, undefined)
  await assert.rejects(generating, /供应商暂时不可用/)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.error, reason)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'failed')
  assert.deepEqual(f.useDesignCanvas.getState().documents.session.nodes, [node])
  await f.useDesignCanvas.getState().retryVideoGeneration('session', 'video')
  assert.equal(calls, 2)
  assert.deepEqual(f.requests[1].args, { ...f.requests[0].args, retry: true })
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video, undefined)
  assert.equal(f.useDesignCanvas.getState().documents.session.nodes[0].source, 'generated.mp4')
})

test('video retry ignores locked or removed nodes and late errors after account reset', async () => {
  const f = fixture()
  const node = { id: 'video', type: 'video', empty: true }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  f.useDesignCanvas.setState({ documents: { session: document } })
  const generating = f.useDesignCanvas.getState().generate('session', { kind: 'video', nodeId: 'video', prompt: '视频', mode: 'text_to_video', model: 'model', references: [], parameters: {} })
  const progress = f.requests[0].options.onprogress
  f.fail(new Error('upstream_error'))
  await assert.rejects(generating)
  f.useDesignCanvas.setState({ documents: { session: { ...document, nodes: [{ ...node, locked: true }] } } })
  await f.useDesignCanvas.getState().retryVideoGeneration('session', 'video')
  f.useDesignCanvas.setState({ documents: { session: { ...document, nodes: [] } } })
  await f.useDesignCanvas.getState().retryVideoGeneration('session', 'video')
  assert.equal(f.requests.length, 1)
  f.useDesignCanvas.getState().reset()
  progress({ message: '正在重试 1/2：late error' })
  assert.deepEqual(f.useDesignCanvas.getState().videoGenerationTasks, {})

  const late = fixture()
  late.useDesignCanvas.setState({ documents: { session: document } })
  const pending = late.useDesignCanvas.getState().generate('session', { kind: 'video', nodeId: 'video', prompt: '视频', mode: 'text_to_video', model: 'model', references: [], parameters: {} })
  late.useDesignCanvas.getState().reset()
  late.fail(new Error('late failure'))
  await assert.rejects(pending)
  assert.deepEqual(late.useDesignCanvas.getState().videoGenerationTasks, {})
  assert.deepEqual(late.useDesignCanvas.getState().errors, {})
})

test('loading a canvas resumes both image and video tasks without submitting generation again', async () => {
  for (const kind of ['image', 'video']) {
    const node = { id: kind, type: kind, empty: true }
    const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
    const request = kind === 'image'
      ? { kind, nodeId: kind, prompt: '原图提示词', parameters: { quality: '2K', aspect_ratio: '1:1', count: 1 } }
      : { kind, nodeId: kind, prompt: '原视频提示词', model: 'video-model', mode: 'text_to_video', references: [], parameters: {} }
    const f = fixture(undefined, async () => ({ document, generationTasks: [{ request, status: 'running', resumable: true }] }))
    await f.useDesignCanvas.getState().load('session')
    assert.equal(f.useDesignCanvas.getState().generating.session[kind], true)
    assert.deepEqual(f.requests.filter(item => item.tool === 'canvas_resume_media').map(item => item.args), [{ sessionId: 'session', nodeId: kind }])
    await f.useDesignCanvas.getState().resync('session')
    assert.equal(f.requests.filter(item => item.tool === 'canvas_resume_media').length, 1, '重连不并发恢复同一个任务')
    assert.equal(f.requests.some(item => item.tool === 'canvas_generate_media'), false)
    f.complete({ document: { ...document, nodes: [{ ...node, empty: false, source: `generated.${kind}` }], updatedAt: 2 }, nodeIds: [kind] })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.useDesignCanvas.getState().documents.session.nodes[0].empty, false)
    assert.equal(f.useDesignCanvas.getState().generating.session[kind], undefined)
  }
})

test('terminal and ambiguous tasks are shown as failures rather than automatically resubmitted', async () => {
  const request = { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }
  const document = { id: 'canvas', nodes: [{ id: 'video', type: 'video', empty: true }], updatedAt: 1 }
  const f = fixture(undefined, async () => ({ document, generationTasks: [{ request, status: 'failed', resumable: false, error: 'media_task_submission_interrupted' }] }))
  await f.useDesignCanvas.getState().load('session')
  assert.equal(f.requests.length, 1)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'failed')
  assert.equal(f.useDesignCanvas.getState().generating.session, undefined)
})

test('a canvas load from before account reset cannot resume the previous account tasks', async () => {
  let finish!: (value: any) => void
  const f = fixture(undefined, () => new Promise(resolve => { finish = resolve }))
  const loading = f.useDesignCanvas.getState().load('session')
  f.useDesignCanvas.getState().reset()
  finish({ document: { id: 'canvas', nodes: [{ id: 'image', type: 'image', empty: true }], updatedAt: 1 }, generationTasks: [{ request: { kind: 'image', nodeId: 'image' }, status: 'running', resumable: true }] })
  await loading
  assert.deepEqual(f.useDesignCanvas.getState().documents, {})
  assert.equal(f.requests.length, 1)
})

test('retry after losing a completed response is explicitly marked and returns the existing result', async () => {
  const node = { id: 'video', type: 'video', source: 'original.mp4' }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  const completed = { document: { ...document, nodes: [{ ...node, source: 'completed.mp4' }], updatedAt: 2 }, nodeIds: ['video'] }
  let calls = 0, submissions = 0
  const f = fixture(async args => {
    calls++
    if (!args.retry) submissions++
    if (calls === 1) throw new Error('response_lost_after_completion')
    assert.equal(args.retry, true)
    return completed
  })
  f.useDesignCanvas.setState({ documents: { session: document } })
  const request = { kind: 'video', nodeId: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await assert.rejects(f.useDesignCanvas.getState().generate('session', request), /response_lost/)
  await f.useDesignCanvas.getState().retryVideoGeneration('session', 'video')
  assert.equal(submissions, 1)
  assert.equal(f.useDesignCanvas.getState().documents.session.nodes[0].source, 'completed.mp4')
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video, undefined)
})

test('video query timeouts automatically resume the persisted task until its completed result arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const node = { id: 'video', type: 'video', source: 'original.mp4' }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  const request = { kind: 'video', nodeId: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  let calls = 0
  const f = fixture(async (_args, options) => {
    calls++
    if (calls === 3) return { document: { ...document, nodes: [{ ...node, source: 'completed.mp4' }], updatedAt: 2 }, nodeIds: ['video'] }
    options.onprogress({ message: 'running' })
    throw new Error('media_video_generation_timeout')
  }, async () => ({ document, generationTasks: [{ request, status: 'failed', error: 'media_video_generation_timeout', resumable: true }] }))
  f.useDesignCanvas.setState({ documents: { session: document } })
  const generating = f.useDesignCanvas.getState().generate('session', request)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'waiting')
  assert.deepEqual(f.useDesignCanvas.getState().videoGenerationTasks.session.video.progress, { kind: 'waitOriginal', seconds: 30 })
  assert.equal(f.useDesignCanvas.getState().generating.session.video, true)
  assert.equal(f.useDesignCanvas.getState().errors.session, undefined)
  await assert.rejects(f.useDesignCanvas.getState().generate('session', request), /canvas_generation_in_progress/)
  t.mock.timers.tick(30_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'waiting')
  await f.useDesignCanvas.getState().resync('session')
  assert.equal(calls, 2, '重连不并发查询正在续查的任务')
  t.mock.timers.tick(30_000)
  await generating
  assert.equal(f.requests.filter(item => item.tool === 'canvas_generate_media').length, 1)
  assert.deepEqual(f.requests.filter(item => item.tool === 'canvas_resume_media').map(item => item.args), [
    { sessionId: 'session', nodeId: 'video' }, { sessionId: 'session', nodeId: 'video' },
  ])
  assert.equal(f.useDesignCanvas.getState().documents.session.nodes[0].source, 'completed.mp4')
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video, undefined)
  assert.equal(f.useDesignCanvas.getState().processing.session.video, undefined)
})

test('video timeout without a persisted resumable task never submits or resumes automatically', async () => {
  const node = { id: 'video', type: 'video', empty: true }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  const f = fixture(async () => { throw new Error('media_video_generation_timeout') }, async () => ({ document, generationTasks: [] }))
  f.useDesignCanvas.setState({ documents: { session: document } })
  await assert.rejects(f.useDesignCanvas.getState().generate('session', { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }), /media_video_generation_timeout/)
  assert.deepEqual(f.requests.map(item => item.tool), ['canvas_generate_media', 'canvas_get'])
  assert.equal(f.useDesignCanvas.getState().processing.session.video, undefined)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'unconfirmed')
})

test('reset during the video timeout delay stops automatic queries for the old account', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }
  const document = { id: 'canvas', nodes: [{ id: 'video', type: 'video', empty: true }], updatedAt: 1 }
  const f = fixture(async () => { throw new Error('media_video_generation_timeout') }, async () => ({ document, generationTasks: [{ request, status: 'failed', resumable: true }] }))
  f.useDesignCanvas.setState({ documents: { session: document } })
  const generating = f.useDesignCanvas.getState().generate('session', request)
  await new Promise(resolve => setImmediate(resolve))
  f.useDesignCanvas.getState().reset()
  t.mock.timers.tick(30_000)
  await generating
  assert.deepEqual(f.requests.map(item => item.tool), ['canvas_generate_media', 'canvas_get'])
  assert.deepEqual(f.useDesignCanvas.getState().videoGenerationTasks, {})
})

test('accepted video query failures remain unconfirmed and manual continuation only resumes the original task', async () => {
  const node = { id: 'video', type: 'video', empty: true }
  const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
  let calls = 0
  const f = fixture(async (_args, options) => {
    calls++
    assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, calls === 1 ? 'running' : 'checking')
    options.onprogress({ message: 'running' })
    assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.progress, 'backendRunning')
    if (calls === 1) throw new TypeError('fetch failed')
    return { document: { ...document, nodes: [{ ...node, empty: false, source: 'completed.mp4' }], updatedAt: 2 }, nodeIds: ['video'] }
  })
  f.useDesignCanvas.setState({ documents: { session: document } })
  await assert.rejects(f.useDesignCanvas.getState().generate('session', { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }), /fetch failed/)
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'unconfirmed')
  await f.useDesignCanvas.getState().retryVideoGeneration('session', 'video')
  assert.deepEqual(f.requests.filter(item => item.tool !== 'canvas_select').map(item => item.tool), ['canvas_generate_media', 'canvas_resume_media'])
  assert.deepEqual(f.requests[1].args, { sessionId: 'session', nodeId: 'video' })
  assert.equal(f.useDesignCanvas.getState().documents.session.nodes[0].source, 'completed.mp4')
})

test('an explicit backend failure after a query timeout stops automatic continuation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }
  const document = { id: 'canvas', nodes: [{ id: 'video', type: 'video', empty: true }], updatedAt: 1 }
  let calls = 0
  const f = fixture(async () => {
    throw new Error(++calls === 1 ? 'media_video_generation_timeout' : 'media_video_generation_failed:provider_failed')
  }, async () => ({ document, generationTasks: [{ request, status: 'failed', resumable: true }] }))
  f.useDesignCanvas.setState({ documents: { session: document } })
  const generating = f.useDesignCanvas.getState().generate('session', request)
  const rejected = assert.rejects(generating, /media_video_generation_failed:provider_failed/)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(30_000)
  await rejected
  assert.equal(f.useDesignCanvas.getState().videoGenerationTasks.session.video.status, 'failed')
  assert.equal(f.useDesignCanvas.getState().generating.session.video, undefined)
  t.mock.timers.tick(60_000)
  assert.equal(calls, 2)
})

test('locking or removing a video during the timeout delay prevents further queries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = { kind: 'video', nodeId: 'video', prompt: '视频', model: 'model', mode: 'text_to_video', references: [], parameters: {} }
  for (const locked of [true, false]) {
    const node = { id: 'video', type: 'video', empty: true }
    const document = { id: 'canvas', nodes: [node], updatedAt: 1 }
    const f = fixture(async () => { throw new Error('media_video_generation_timeout') }, async () => ({ document, generationTasks: [{ request, status: 'failed', resumable: true }] }))
    f.useDesignCanvas.setState({ documents: { session: document } })
    const generating = f.useDesignCanvas.getState().generate('session', request)
    const rejected = assert.rejects(generating, locked ? /canvas_generation_target_locked/ : /canvas_generation_target_changed/)
    await new Promise(resolve => setImmediate(resolve))
    f.useDesignCanvas.setState({ documents: { session: { ...document, nodes: locked ? [{ ...node, locked: true }] : [] } } })
    t.mock.timers.tick(30_000)
    await rejected
    assert.deepEqual(f.requests.map(item => item.tool), ['canvas_generate_media', 'canvas_get'])
    assert.equal(f.useDesignCanvas.getState().processing.session.video, undefined)
  }
})
