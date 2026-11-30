/**
 * [INPUT]: 依赖媒体导出任务与门控的编码、保存回调。
 * [OUTPUT]: 验证任务快照、状态、取消、重试和写入后的回执。
 * [POS]: 渲染端媒体工程导出回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

type Jobs = typeof import('../src/features/design-canvas/media-project-export-jobs.ts')
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const node: MediaProjectCanvasNode = { id: 'p', type: 'media-project', projectKind: 'video', title: '原始工程', x: 0, y: 0, width: 640, height: 360, zIndex: 1, durationMs: 1000, tracks: [{ id: 'v', name: '视频', kind: 'video', clips: [{ id: 'i', kind: 'image', source: 'frame.png', startMs: 0, durationMs: 1000 }] }] }
function setup(t: test.TestContext, encode?: (...args: any[]) => Promise<Blob>, save?: (...args: any[]) => Promise<any>) {
  const encodings: any[][] = [], saves: any[][] = []
  const exporter = async (...args: any[]) => { encodings.push(args); return encode ? encode(...args) : new Blob(['encoded']) }
  const loader = createSourceLoader({ './media-project-export': { exportMediaProjectVideo: exporter, exportMediaProjectWav: exporter, downloadMediaProject: async (...args: any[]) => { saves.push(args); return save ? save(...args) : { saved: true, path: '/tmp/output.mp4' } } } })
  const api = loader.load(loader.source('features/design-canvas/media-project-export-jobs.ts')) as Jobs
  t.after(() => { for (const job of Object.values(api.useMediaProjectExportJobs.getState().jobs)) api.dismissMediaProjectExport(job.sessionId, job.nodeId) })
  const plan: Parameters<Jobs['startMediaProjectExport']>[0] = { untitledName: '视频工程', sessionId: 's', designPath: 'd', node: structuredClone(node), destination: 'local', choice: { format: 'mp4', settings: { width: 1280, height: 720, frameRate: 30, bitrate: 2_500_000, codec: 'avc', audioBitrate: 192_000 } } }
  const job = (sessionId = 's') => api.useMediaProjectExportJobs.getState().jobs[api.mediaProjectExportKey(sessionId, 'p')]!
  return { api, plan, encodings, saves, job }
}

test('export owns an immutable snapshot, rejects duplicates and publishes only visible progress changes', async t => {
  const gate = deferred<Blob>(), h = setup(t, () => gate.promise)
  const pending = h.api.startMediaProjectExport(h.plan)
  const options = h.encodings[0]![4]
  h.plan.node.title = '之后修改的标题'; h.plan.node.width = 1920; h.plan.node.tracks[0]!.clips[0]!.durationMs = 9000
  assert.equal(h.encodings[0]![2].title, '原始工程')
  assert.equal(h.encodings[0]![2].width, 640)
  assert.equal(h.encodings[0]![2].tracks[0].clips[0].durationMs, 1000)
  await h.api.startMediaProjectExport(h.plan)
  assert.equal(h.encodings.length, 1)
  options.onProgress({ phase: 'rendering', progress: .5 })
  const halfway = h.job()
  assert.equal(halfway.progress.progress, .49)
  options.onProgress({ phase: 'rendering', progress: .501 })
  assert.equal(h.job(), halfway, '未改变可见百分比不重渲染状态标签')
  options.onProgress({ phase: 'encoding', progress: .2 })
  assert.equal(h.job().progress.progress, .49, '阶段变化不能倒退整体进度')
  gate.resolve(new Blob(['encoded'])); await pending
  assert.equal(h.job().status, 'succeeded')
  assert.equal(h.job().filePath, '/tmp/output.mp4')
  assert.equal(h.saves[0]![1], '原始工程')
  const completed = h.job()
  options.onProgress({ phase: 'rendering', progress: .1 })
  assert.equal(h.job(), completed, '迟到的编码回调不能修改已完成任务')
})

test('sessions own independent jobs and only explicit cancellation stops the chosen export', async t => {
  const gate = deferred<Blob>(), h = setup(t, () => gate.promise)
  const first = h.api.startMediaProjectExport(h.plan)
  const second = h.api.startMediaProjectExport({ ...h.plan, sessionId: 'other' })
  assert.equal(h.encodings.length, 2)
  assert.equal(h.api.cancelMediaProjectExport('s', 'p'), true)
  assert.equal(h.encodings[0]![4].signal.aborted, true)
  assert.equal(h.encodings[1]![4].signal.aborted, false)
  gate.resolve(new Blob(['encoded'])); await Promise.all([first, second])
  assert.equal(h.job().status, 'cancelled')
  assert.equal(h.job('other').status, 'succeeded')
  assert.equal(h.saves.length, 1)
})

test('canvas writing keeps 98 percent, cannot cancel a commit and records the created result', async t => {
  const gate = deferred<void>(), h = setup(t)
  let began!: () => void
  const started = new Promise<void>(resolve => { began = resolve })
  const pending = h.api.startMediaProjectExport({ ...h.plan, destination: 'canvas', onExportToCanvas: async (_blob, format, size, durationMs, signal) => {
    assert.equal(format, 'mp4'); assert.deepEqual(size, { width: 1280, height: 720 }); assert.equal(durationMs, 1000)
    assert.equal(signal.aborted, false); began(); await gate.promise; return { nodeId: 'result' }
  } })
  await started
  assert.equal(h.job().writing, 'canvas')
  assert.equal(h.job().progress.progress, .98)
  assert.equal(h.api.cancelMediaProjectExport('s', 'p'), false)
  gate.resolve(); await pending
  assert.equal(h.job().status, 'succeeded')
  assert.equal(h.job().resultNodeId, 'result')
  assert.equal(h.job().writing, undefined)
})

test('failed exports remain visible and retry the original snapshot with a new task identity', async t => {
  let count = 0
  const h = setup(t, async () => { if (!count++) throw new Error('编码失败'); return new Blob(['encoded']) })
  await h.api.startMediaProjectExport(h.plan)
  const failed = h.job()
  assert.equal(failed.status, 'failed'); assert.equal(failed.error, '编码失败')
  h.plan.node.title = '修改后的标题'
  await h.api.retryMediaProjectExport('s', 'p')
  assert.equal(h.job().status, 'succeeded')
  assert.notEqual(h.job().id, failed.id)
  assert.equal(h.encodings[1]![2].title, '原始工程')
  assert.equal(h.job().error, undefined)
})

for (const cancelled of [false, true]) test(`local saving ${cancelled ? 'cancellation is not success' : 'does not claim a browser download is already on disk'}`, async t => {
  const h = setup(t, undefined, async () => cancelled ? { saved: false } : undefined)
  await h.api.startMediaProjectExport(h.plan)
  assert.equal(h.job().status, cancelled ? 'cancelled' : 'succeeded')
  assert.equal(h.job().completion, cancelled ? undefined : 'downloading')
  assert.equal(h.job().error, undefined)
})

test('background media imports preserve the current canvas selection while ordinary imports still select their result', async t => {
  const source = { id: 'source', type: 'text' as const, content: '正在编辑', x: 0, y: 0, width: 400, height: 300, zIndex: 1, fontFamily: 'Arial', fontSize: 32, fontWeight: 400, color: '#111111', textAlign: 'left' as const, lineHeight: 1.2, letterSpacing: 0 }
  const nodes: any[] = [source]
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/host': { host: {} },
    '@/entities/account/store': { useAuth: { getState: () => ({}) } },
    '@/services/design': { designCall: async (tool: string, args: any) => {
      if (tool === 'canvas_select') return { selection: { nodeIds: args.nodeIds, focusedNodeId: args.focusedNodeId } }
      assert.ok(tool === 'canvas_import_video' || tool === 'canvas_import_audio')
      const type = tool === 'canvas_import_video' ? 'video' : 'audio', id = `${type}-${nodes.length}`
      nodes.push({ id, type, source: `assets/${id}`, x: 600, y: 0, width: 640, height: 360, zIndex: nodes.length, durationMs: 1000 })
      return { document: { schemaVersion: 1, id: 'c', nodes: [...nodes], createdAt: 1, updatedAt: nodes.length }, nodeIds: [id] }
    } },
  })
  const store = loader.load(loader.source('entities/design-canvas/store.ts')).useDesignCanvas as typeof import('../src/entities/design-canvas/store.ts').useDesignCanvas
  t.after(() => store.getState().reset())
  const selection = { nodeIds: ['source'], focusedNodeId: 'source' }
  store.setState({ documents: { s: { schemaVersion: 1, id: 'c', title: '画布', nodes: [source], createdAt: 1, updatedAt: 1 } }, selected: { s: selection } })
  const input = { name: 'result', uploadId: 'upload', x: 600, y: 0, durationMs: 1000 }
  const video = await store.getState().importVideo('s', { ...input, width: 640, height: 360 }, { select: false })
  assert.equal(video, 'video-1')
  assert.deepEqual(store.getState().selected.s, selection)
  const audio = await store.getState().importAudio('s', input, { select: false })
  assert.equal(audio, 'audio-2')
  assert.deepEqual(store.getState().selected.s, selection)
  assert.equal(store.getState().past.s!.length, 2, '后台导入仍可独立撤销')
  const ordinary = await store.getState().importAudio('s', input)
  assert.deepEqual(store.getState().selected.s, { nodeIds: [ordinary], focusedNodeId: ordinary })
})
