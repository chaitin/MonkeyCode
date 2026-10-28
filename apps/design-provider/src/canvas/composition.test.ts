import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanvasDocument, CanvasNode, MediaProjectCanvasNode } from '@monkeyai/protocol'
import { DESIGN_CANVAS_TOOLS } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import { composeMediaProject, type CompositionInput } from './composition.ts'
import { CanvasStore, parseCanvasDocument } from './store.ts'
import { DesignCanvasService } from './service.ts'
import { CANVAS_TOOLS, CanvasTools } from './tools.ts'

const base = { x: 0, y: 0, width: 900, height: 1600, zIndex: 0 }
const nodes: CanvasNode[] = [
  { ...base, id: 'frame', type: 'image', source: 'assets/images/frame.png', title: '分镜 01' },
  { ...base, id: 'video', type: 'video', source: 'assets/videos/shot.mp4', title: '镜头组 02', durationMs: 10_000, trimStartMs: 500, trimEndMs: 9_000 },
  { ...base, id: 'audio', type: 'audio', source: 'assets/audio/ambience.wav', title: '环境声', durationMs: 20_000 },
]
const document = (items = nodes): CanvasDocument => ({ schemaVersion: 1, id: 'canvas', title: '短剧', createdAt: 1, updatedAt: 1, nodes: structuredClone(items) })
const reason = (value: string) => (error: { data?: { reason?: string } }) => error.data?.reason === value

test('composition keeps shot order and explicit source ranges, with a separate shared audio track', () => {
  const current = document(), before = structuredClone(current)
  const result = composeMediaProject(current, { title: '整片', expected_duration_ms: 8_000, clips: [
    { node_id: 'video', source_start_ms: 1_000, source_end_ms: 3_000, title: '动作前段' },
    { node_id: 'video', source_start_ms: 3_000, source_end_ms: 6_000, title: '反应后段' },
    { node_id: 'frame', duration_ms: 3_000 },
    { node_id: 'audio', start_ms: 0, source_start_ms: 0, source_end_ms: 8_000 },
  ] })
  assert.deepEqual(current, before)
  assert.deepEqual(result.sourceIds, ['video', 'frame', 'audio'])
  const visual = result.node.tracks.find(track => track.kind === 'video')!
  assert.deepEqual(visual.clips.map(clip => ['title' in clip ? clip.title : undefined, clip.startMs, clip.durationMs]), [['动作前段', 0, 2_000], ['反应后段', 2_000, 3_000], ['分镜 01', 5_000, 3_000]])
  assert.deepEqual(result.node.tracks.find(track => track.kind === 'audio')!.clips.map(clip => [clip.startMs, clip.durationMs]), [[0, 8_000]])
  assert.equal(result.node.durationMs, 8_000)
  assert.equal(result.node.x, 948)
  assert.equal(result.node.width / result.node.height, 9 / 16)
  assert.doesNotThrow(() => parseCanvasDocument(document([...nodes, result.node])))
})

test('animatic uses only real images with declared durations; video defaults preserve trims', () => {
  const preview = composeMediaProject(document(), { title: '动态分镜预览', expected_duration_ms: 3_000, clips: [{ node_id: 'frame', duration_ms: 1_000 }, { node_id: 'frame', duration_ms: 2_000 }] }).node
  assert.deepEqual(preview.tracks[0]!.clips.map(clip => clip.kind), ['image', 'image'])
  const video = composeMediaProject(document(), { title: '视频工程', clips: [{ node_id: 'video' }] }).node
  const clip = video.tracks[0]!.clips[0]!
  assert.equal(clip.durationMs, 8_500)
  assert.ok('sourceStartMs' in clip)
  assert.equal(clip.sourceStartMs, 500)
  assert.equal(clip.sourceEndMs, 9_000)
})

test('composition preserves styled container subtitles without changing original source times', () => {
  const current = document()
  const video = current.nodes.find(node => node.id === 'video')!
  assert.equal(video.type, 'video')
  if (video.type !== 'video') return
  video.subtitles = [{ id: 's1', text: '对白', x: .5, y: .15, fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', backgroundColor: '#000000', startMs: 500, endMs: 3_000 }]
  const result = composeMediaProject(current, { title: '带字幕', clips: [{ node_id: 'video', start_ms: 2_000, source_start_ms: 1_000, source_end_ms: 4_000 }] }).node
  const clip = result.tracks[0]!.clips[0]!
  assert.ok(clip.kind === 'video')
  assert.deepEqual(clip.subtitles, video.subtitles)
  assert.notEqual(clip.subtitles, video.subtitles)
  assert.doesNotThrow(() => parseCanvasDocument(document([result])))
})

test('invalid inputs never silently shorten, extend, overlap, skip missing shots or discard container effects', () => {
  const inputs: CompositionInput[] = [
    { title: 'x', clips: [] },
    { title: 'x', clips: [{ node_id: 'missing' }] },
    { title: 'x', clips: [{ node_id: 'frame' }] },
    { title: 'x', clips: [{ node_id: 'frame', duration_ms: 0 }] },
    { title: 'x', clips: [{ node_id: 'video', source_start_ms: 0 }] },
    { title: 'x', clips: [{ node_id: 'video', source_end_ms: 10_001 }] },
    { title: 'x', clips: [{ node_id: 'video', source_start_ms: 2_000, source_end_ms: 1_000 }] },
    { title: 'x', clips: [{ node_id: 'video', source_start_ms: 500, source_end_ms: 1_000, duration_ms: 1_000 }] },
    { title: 'x', clips: [{ node_id: 'video' }, { node_id: 'frame', start_ms: 1_000, duration_ms: 2_000 }] },
    { title: 'x', clips: [{ node_id: 'video' }], expected_duration_ms: 60_000 },
    { title: 'x', clips: [{ node_id: 'video', duration_ms: Number.NaN }] },
    { title: 'x', clips: [{ node_id: 'video', source_path: '/outside.mp4' } as never] },
    { title: 'x', clips: [{ node_id: 'audio' }] },
  ]
  for (const input of inputs) assert.throws(() => composeMediaProject(document(), input))
  for (const patch of [{ empty: true }, { watermark: { text: '标记' } }, { colorGrading: { brightness: 1 } }, { clips: [{ id: 'sequence' }] }]) {
    const changed = document(nodes.map(node => node.id === 'video' ? { ...node, ...patch } as CanvasNode : node))
    assert.throws(() => composeMediaProject(changed, { title: 'x', clips: [{ node_id: 'video' }] }))
  }
})

test('Canvas MCP composes and persists a real editable project atomically without mutating source nodes', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-compose-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '短剧' })
  for (const node of nodes) {
    const path = join(workspace, '.monkeyai/design/canvas', 'source' in node ? node.source! : '')
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'local media bytes')
    store.apply(location, { type: 'node.create', node })
  }
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const notifications: unknown[] = []
  const tools = new CanvasTools({ service, session: () => 's', changed: (...args) => notifications.push(args), capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  assert.ok(DESIGN_CANVAS_TOOLS.includes('canvas_compose_media_project'))
  assert.ok(CANVAS_TOOLS.find(tool => tool.name === 'canvas_compose_media_project'))
  const result = await tools.handle('canvas_compose_media_project', { title: '预览', clips: [{ node_id: 'frame', duration_ms: 2_000 }, { node_id: 'video', source_start_ms: 500, source_end_ms: 3_500 }], expected_duration_ms: 5_000 }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const data = result.structuredContent as { node: MediaProjectCanvasNode; quality_verdict: string }
  assert.equal(data.quality_verdict, 'not_assessed')
  assert.equal(data.node.durationMs, 5_000)
  assert.equal(notifications.length, 1)
  const saved = new CanvasStore().get(location)
  assert.deepEqual(saved.nodes.slice(0, 3), nodes)
  assert.deepEqual(saved.nodes[3], data.node)
  const before = structuredClone(saved)
  await assert.rejects(service.composeMediaProject('s', { title: '失败', clips: [{ node_id: 'frame', duration_ms: 2_000 }, { node_id: 'missing' }] }))
  assert.deepEqual(store.get(location), before, '任一镜失败时整个工程不落盘')
  await service.activity.run('s', ['video'], 'generating', async () => {
    await assert.rejects(service.composeMediaProject('s', { title: '忙碌', clips: [{ node_id: 'video' }] }), /canvas_node_busy/)
  })
  assert.deepEqual(store.get(location), before)
})

test('composition rejects absent files and symlink escapes before saving a project', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-compose-path-')), outside = mkdtempSync(join(tmpdir(), 'canvas-compose-outside-'))
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '短剧' })
  store.apply(location, { type: 'node.create', node: nodes[0]! })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const input = { title: '预览', clips: [{ node_id: 'frame', duration_ms: 1_000 }] }
  await assert.rejects(service.composeMediaProject('s', input), reason('canvas_composition_source_unavailable'))
  const asset = join(workspace, '.monkeyai/design/canvas/assets/images/frame.png')
  mkdirSync(join(asset, '..'), { recursive: true })
  writeFileSync(join(outside, 'private.png'), 'private')
  symlinkSync(join(outside, 'private.png'), asset)
  await assert.rejects(service.composeMediaProject('s', input), reason('canvas_composition_source_unavailable'))
  assert.equal(store.get(location).nodes.length, 1)
})
