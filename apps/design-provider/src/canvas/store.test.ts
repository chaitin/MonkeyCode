/**
 * [INPUT]: 依赖真实临时目录、CanvasStore 和原子文件写入。
 * [OUTPUT]: 验证节点契约、画布操作、存储与恢复行为。
 * [POS]: 画布持久存储的行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs, { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEDIA_PROJECT_BLEND_MODES, MEDIA_PROJECT_EFFECT_PARAMETERS, type AudioCanvasNode, type CanvasDocument, type HtmlCanvasNode, type ImageCanvasNode, type MediaProjectCanvasNode, type TextCanvasNode, type VideoCanvasNode } from '@monkeyai/protocol'
import { MAX_HTML_ARTIFACT_BYTES } from '@monkeyai/protocol/html-artifact'
import { CanvasError, CanvasStore, applyCanvasOperation, parseCanvasDocument, parseCanvasOperation } from './store.ts'

const image = (overrides: Partial<ImageCanvasNode> = {}): ImageCanvasNode => ({
  id: 'image-1', type: 'image', x: 0, y: 0, width: 320, height: 180, zIndex: 0, source: 'assets/images/hero.png', ...overrides,
})
const html = (overrides: Partial<HtmlCanvasNode> = {}): HtmlCanvasNode => ({
  id: 'html-1', type: 'html', x: 20, y: 30, width: 1440, height: 900, zIndex: 1, entry: 'artifacts/html-1/index.html', ...overrides,
})
const video = (overrides: Partial<VideoCanvasNode> = {}): VideoCanvasNode => ({
  id: 'video-1', type: 'video', x: 0, y: 0, width: 800, height: 450, zIndex: 2, source: 'assets/videos/clip.mp4', durationMs: 6000, trimStartMs: 0, trimEndMs: 6000, parameters: { aspectRatio: '16:9', durationSeconds: 6 }, versions: [], ...overrides,
})
const audio = (overrides: Partial<AudioCanvasNode> = {}): AudioCanvasNode => ({
  id: 'audio-1', type: 'audio', x: 0, y: 0, width: 480, height: 112, zIndex: 3, source: 'assets/audio/voice.m4a', durationMs: 5000, ...overrides,
})
const textNode = (overrides: Partial<TextCanvasNode> = {}): TextCanvasNode => ({
  id: 'text-1', type: 'text', x: 0, y: 0, width: 360, height: 120, zIndex: 4, content: '标题', fontFamily: 'Arial', fontSize: 32, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.4, letterSpacing: 0, ...overrides,
})
const project = (overrides: Partial<MediaProjectCanvasNode> = {}): MediaProjectCanvasNode => ({
  id: 'project-1', type: 'media-project', projectKind: 'video', title: '视频工程', x: 0, y: 0, width: 640, height: 360, zIndex: 5, durationMs: 2_000, tracks: [{ id: 'video-track-1', kind: 'video', name: '视频轨道 1', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/clip.mp4', startMs: 0, durationMs: 2_000 }] }], ...overrides,
})
const document = (): CanvasDocument => ({ schemaVersion: 1, id: 'canvas-1', title: 'Canvas', nodes: [], createdAt: 10, updatedAt: 10 })

function fixture(t: TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  return { workspace, store: new CanvasStore() }
}

for (const stage of ['script', 'storyboard', 'film']) test(`old ${stage} canvas remains readable without changing files or activating old production`, t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: '旧画布' })
  const input = { workspace, canvasId: 'canvas-1' }
  const path = join(workspace, '.monkeyai/design/canvas-1/canvas.json')
  const legacy = { version: 1, stage, revision: 17, sealed: true, scriptSnapshot: '原始剧本', jobs: [
    { id: 'script', kind: 'script', nodeId: 'text-1', title: '剧本', status: 'completed', dependsOn: [] },
    { id: 'video', kind: 'video', nodeId: 'video-1', title: '原视频', status: 'running', dependsOn: ['script'], approved: true, submitted: { nodeId: 'video-1', kind: 'video', model: 'original-model', parameters: { duration_seconds: 6 } } },
    { id: 'project', kind: 'project', nodeId: 'project-1', title: '工程', status: 'completed', dependsOn: ['video'] },
  ], revisions: [{ id: 'old-version', baseJobs: [{ nodeId: 'old-video', submitted: { request: 'original-request' } }] }] }
  const group = { id: 'old-group', type: 'group', title: '我的原分组', x: 500, y: 600, width: 300, height: 220, zIndex: 6 }
  const nodes = [textNode({ content: '用户最后编辑的剧本', contentFormat: 'markdown', versions: [{ content: '前一稿', createdAt: 5 }] }), image({ groupId: group.id }), video({ groupId: group.id }), audio(), project(), group]
  const original = { ...document(), nodes: [{ ...nodes[0], production: legacy }, ...nodes.slice(1)] }
  const bytes = JSON.stringify(original, null, 2)
  writeFileSync(path, bytes)
  const opened = store.get(input)
  assert.equal(readFileSync(path, 'utf8'), bytes, '打开旧画布不得重写磁盘文件')
  assert.deepEqual(opened.nodes.slice(1), nodes.slice(1), '原素材、工程、分组及布局原样保留')
  const manuscript = opened.nodes[0] as TextCanvasNode
  assert.equal(manuscript.content, '用户最后编辑的剧本')
  assert.deepEqual(manuscript.versions, [{ content: '前一稿', createdAt: 5 }])
  assert.equal(manuscript.production, undefined, '旧授权不得进入新操作执行路径')
  assert.deepEqual(manuscript.archivedProduction, legacy, '供应商请求、旧授权、快照和修订记录完整存档')
  store.apply(input, { type: 'node.move', nodeId: 'image-1', x: 700, y: 800 })
  const reopened = new CanvasStore().get(input)
  assert.deepEqual((reopened.nodes[0] as TextCanvasNode).archivedProduction, legacy, '另一次编辑和重启后也不能丢失旧记录')
  assert.deepEqual(reopened.nodes.filter(node => node.id !== 'image-1'), opened.nodes.filter(node => node.id !== 'image-1'))
  store.apply(input, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '继续编辑原文稿' } })
  assert.deepEqual((store.get(input).nodes[0] as TextCanvasNode).archivedProduction, legacy)
  assert.equal(JSON.stringify(original, null, 2), bytes, '读取不修改输入对象')
})

test('invalid new production is not silently discarded as legacy data', () => {
  assert.throws(() => parseCanvasDocument({ ...document(), nodes: [{ ...textNode(), production: { version: 2, jobs: [] } }] }), /invalid_canvas_production/)
})

test('text whiteboards validate Markdown, source links and bounded recoverable history', () => {
  let current = applyCanvasOperation(document(), { type: 'node.create', node: textNode({ content: '原稿' }) }, 20)
  for (let index = 0; index < 12; index++) {
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: `## 剧本 ${index}`, contentFormat: 'markdown', textRole: 'script', sourceNodeId: 'source-1', sourceContent: '当前方案' } }, 30 + index)
  }
  const node = current.nodes[0] as TextCanvasNode
  assert.equal(node.contentFormat, 'markdown')
  assert.equal(node.sourceContent, '当前方案')
  assert.equal(node.versions?.length, 10)
  assert.equal(node.versions?.at(-1)?.content, '## 剧本 10')
  const restored = applyCanvasOperation(current, { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: node.versions![0]!.content } }, 50).nodes[0] as TextCanvasNode
  assert.equal(restored.versions?.at(-1)?.content, node.content)
  const cleared = applyCanvasOperation(current, { type: 'node.update', nodeId: node.id, patch: { type: 'text', contentFormat: null, textRole: null, sourceNodeId: null, sourceContent: null } }, 60).nodes[0] as TextCanvasNode
  assert.equal(cleared.contentFormat, undefined, '撤销新增字段时允许清除')
  assert.equal(cleared.sourceNodeId, undefined)
  for (const patch of [{ contentFormat: 'html' }, { textRole: 'production' }, { content: 'x'.repeat(20001) }, { sourceContent: 'x'.repeat(20001) }, { versions: [] }]) {
    assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'text', ...patch } }))
  }
  assert.throws(() => parseCanvasDocument({ ...current, nodes: [{ ...node, versions: [{ content: 'old', contentFormat: 'html', createdAt: 1 }] }] }))
})

test('text history skips initial blank placeholders but retains later cleared drafts', () => {
  for (const blank of ['', ' \n\t ']) {
    let current = applyCanvasOperation(document(), { type: 'node.create', node: textNode({ content: blank }) }, 20)
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', contentFormat: 'markdown' } }, 21)
    assert.deepEqual((current.nodes[0] as TextCanvasNode).versions ?? [], [], '空容器仅变更格式不产生历史')
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '第一稿' } }, 30)
    assert.deepEqual((current.nodes[0] as TextCanvasNode).versions ?? [], [], '首次填充不归档空容器')
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '第二稿' } }, 40)
    assert.deepEqual((current.nodes[0] as TextCanvasNode).versions?.map(version => version.content), ['第一稿'])
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '' } }, 50)
    current = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '重写稿' } }, 60)
    const versions = (current.nodes[0] as TextCanvasNode).versions
    assert.deepEqual(versions?.map(version => version.content), ['第一稿', '第二稿', ''], '主动清空后的状态仍可恢复')
    assert.deepEqual(versions?.map(version => version.createdAt), [40, 50, 60])
    const unchanged = applyCanvasOperation(current, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '重写稿' } }, 70)
    assert.deepEqual((unchanged.nodes[0] as TextCanvasNode).versions, versions, '未改正文不追加历史')
  }
})

test('canvas operations are immutable and preserve creation time', () => {
  const original = document()
  const created = applyCanvasOperation(original, { type: 'node.create', node: image() }, 20)
  assert.deepEqual(original.nodes, [])
  assert.equal(created.createdAt, 10)
  assert.equal(created.updatedAt, 20)
  const moved = applyCanvasOperation(created, { type: 'node.move', nodeId: 'image-1', x: -50, y: 42 }, 30)
  assert.deepEqual([moved.nodes[0]?.x, moved.nodes[0]?.y], [-50, 42])
  assert.deepEqual([created.nodes[0]?.x, created.nodes[0]?.y], [0, 0])
  const resized = applyCanvasOperation(moved, { type: 'node.resize', nodeId: 'image-1', width: 640, height: 360 }, 40)
  assert.deepEqual([resized.nodes[0]?.width, resized.nodes[0]?.height], [640, 360])
  const reordered = applyCanvasOperation(resized, { type: 'node.reorder', nodeId: 'image-1', zIndex: 9 }, 50)
  assert.equal(reordered.nodes[0]?.zIndex, 9)
  const deleted = applyCanvasOperation(reordered, { type: 'node.delete', nodeId: 'image-1' }, 60)
  assert.deepEqual(deleted.nodes, [])
})

test('only changed manual resizes remember the latest long edge per container type', () => {
  const original = applyCanvasOperation(document(), { type: 'node.batch', operations: [
    { type: 'node.create', node: image() },
    { type: 'node.create', node: image({ id: 'image-2' }) },
    { type: 'node.create', node: video() },
  ] })
  const automatic = applyCanvasOperation(original, { type: 'node.resize', nodeId: 'image-1', width: 800, height: 450 })
  assert.equal(automatic.containerLongEdges, undefined)
  const unchanged = applyCanvasOperation(automatic, { type: 'node.resize', nodeId: 'image-1', width: 800, height: 450, userInitiated: true })
  assert.equal(unchanged.containerLongEdges, undefined, '按下后未改变尺寸不应产生偏好')
  const manual = applyCanvasOperation(unchanged, { type: 'node.batch', operations: [
    { type: 'node.resize', nodeId: 'image-1', width: 900, height: 600, userInitiated: true },
    { type: 'node.resize', nodeId: 'video-1', width: 360, height: 640, userInitiated: true },
    { type: 'node.resize', nodeId: 'image-2', width: 300, height: 720, userInitiated: true },
  ] })
  assert.deepEqual(manual.containerLongEdges, { image: 720, video: 640 })
  assert.equal(original.containerLongEdges, undefined, '不得修改原文档')
  const automated = applyCanvasOperation(manual, { type: 'node.resize', nodeId: 'image-2', width: 1500, height: 1000 })
  const deleted = applyCanvasOperation(automated, { type: 'node.delete', nodeId: 'image-2' })
  assert.deepEqual(deleted.containerLongEdges, manual.containerLongEdges, '自动调整或删除来源不清除用户偏好')
  assert.deepEqual(parseCanvasDocument(JSON.parse(JSON.stringify(deleted))).containerLongEdges, manual.containerLongEdges)
  assert.throws(() => applyCanvasOperation(manual, { type: 'node.resize', nodeId: 'missing', width: 1, height: 1, userInitiated: true }))
  assert.deepEqual(manual.containerLongEdges, { image: 720, video: 640 }, '失败的操作不能改变偏好')
})

test('container size preferences survive reopening and stay local to each canvas', t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'First' })
  store.create(workspace, { id: 'canvas-2', title: 'Second' })
  const location = { workspace, canvasId: 'canvas-1' }
  store.apply(location, { type: 'node.create', node: image() })
  store.apply(location, { type: 'node.resize', nodeId: 'image-1', width: 450, height: 800, userInitiated: true })
  const reopened = new CanvasStore()
  assert.deepEqual(reopened.get(location).containerLongEdges, { image: 800 })
  assert.equal(reopened.get({ workspace, canvasId: 'canvas-2' }).containerLongEdges, undefined)
  for (const containerLongEdges of [{ image: 0 }, { image: -1 }, { image: Infinity }, { image: '800' }, { group: 800 }, []]) {
    assert.throws(() => parseCanvasDocument({ ...document(), containerLongEdges }))
  }
  assert.throws(() => parseCanvasOperation({ type: 'node.resize', nodeId: 'image-1', width: 800, height: 450, userInitiated: 'yes' }))
})

test('image edits and batch operations stay validated and atomic', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: image() })
  const edited = applyCanvasOperation(created, { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', rotation: 90, flipX: true, opacity: 0.6, crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.7 }, mask: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1 }] } },
    { type: 'node.move', nodeId: 'image-1', x: 40, y: 50 },
  ] }, 30)
  const node = edited.nodes[0] as ImageCanvasNode
  assert.equal(node.rotation, 90)
  assert.equal(node.opacity, 0.6)
  assert.deepEqual([node.x, node.y], [40, 50])
  assert.throws(() => applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', opacity: 2 } }), (error: CanvasError) => error.reason === 'invalid_canvas_image_opacity')
  assert.deepEqual(created.nodes[0], image())
})

test('image markups stay editable overlays and reject malformed strokes', () => {
  const brush = { id: 'stroke-1', kind: 'brush' as const, color: '#E23D3D', size: 0.02, opacity: 1, points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 }] }
  const label = { id: 'label-1', kind: 'text' as const, color: '#111111', x: 0.2, y: 0.3, width: 0.4, height: 0.08, text: '新品', fontSize: 0.06, fontWeight: 600 as const }
  const created = applyCanvasOperation(document(), { type: 'node.create', node: image({ markups: [brush, label] }) })
  const node = created.nodes[0] as ImageCanvasNode
  assert.deepEqual(node.markups, [brush, label])
  const cleared = applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', markups: null } })
  assert.equal((cleared.nodes[0] as ImageCanvasNode).markups, undefined)
  const reparsed = parseCanvasDocument(JSON.parse(JSON.stringify(created)))
  assert.deepEqual((reparsed.nodes[0] as ImageCanvasNode).markups, [brush, label])
  for (const markups of [[{ ...brush, color: 'red' }], [{ ...brush, points: [] }], [{ ...label, text: '' }], [{ ...brush, id: 'label-1' }, label], [{ ...brush, extra: true }]]) {
    assert.throws(() => applyCanvasOperation(document(), { type: 'node.create', node: image({ markups }) }), (error: CanvasError) => error.reason === 'invalid_canvas_image_markup')
  }
})

test('HTML nodes preserve validated empty state, pass-through interaction and content dimensions', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: html({ empty: true, passThrough: true, contentWidth: 1080, contentHeight: 1440 }) })
  const node = created.nodes[0] as HtmlCanvasNode
  assert.equal(node.empty, true)
  assert.equal(node.passThrough, true)
  assert.deepEqual([node.contentWidth, node.contentHeight], [1080, 1440])
  const resized = applyCanvasOperation(created, { type: 'node.resize', nodeId: 'html-1', width: 540, height: 720 })
  assert.deepEqual([(resized.nodes[0] as HtmlCanvasNode).contentWidth, (resized.nodes[0] as HtmlCanvasNode).contentHeight], [1080, 1440])
  const updated = applyCanvasOperation(resized, { type: 'node.update', nodeId: 'html-1', patch: { type: 'html', empty: null, passThrough: false } })
  assert.equal((updated.nodes[0] as HtmlCanvasNode).empty, undefined)
  assert.equal((updated.nodes[0] as HtmlCanvasNode).passThrough, false)
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: html({ empty: 'yes' as never }) }), (error: CanvasError) => error.reason === 'invalid_canvas_html_empty')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: html({ passThrough: 'yes' as never }) }), (error: CanvasError) => error.reason === 'invalid_canvas_html_pass_through')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: html({ contentWidth: 0 }) }), (error: CanvasError) => error.reason === 'invalid_canvas_html_content_width')
})

test('obsolete text-only poster flags are not retained or accepted as HTML patches', () => {
  const parsed = parseCanvasOperation({ type: 'node.create', node: { ...html(), posterMode: 'text_only' } })
  assert.equal(parsed.type, 'node.create')
  if (parsed.type === 'node.create') assert.equal('posterMode' in parsed.node, false)
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'html-1', patch: { type: 'html', posterMode: 'text_only' } }), (error: CanvasError) => error.reason === 'invalid_canvas_node_patch')
})

test('video title origins persist and title patches mark manual names', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: video({ title: '自动名称', titleSource: 'prompt' }) })
  assert.equal((parseCanvasDocument(created).nodes[0] as VideoCanvasNode).titleSource, 'prompt')
  const moved = applyCanvasOperation(created, { type: 'node.move', nodeId: 'video-1', x: 10, y: 20 })
  assert.equal((moved.nodes[0] as VideoCanvasNode).titleSource, 'prompt')
  const renamed = applyCanvasOperation(moved, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', title: '自动名称' } })
  assert.equal((renamed.nodes[0] as VideoCanvasNode).titleSource, 'user')
  const cleared = applyCanvasOperation(renamed, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', title: null } })
  assert.equal(cleared.nodes[0]?.title, undefined)
  assert.equal((cleared.nodes[0] as VideoCanvasNode).titleSource, undefined)
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: video({ titleSource: 'invalid' as never }) }), (error: CanvasError) => error.reason === 'invalid_canvas_video_title_source')
})

test('video nodes validate non-destructive trim ranges and version history', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: video() })
  const version = { id: 'version-1', source: 'assets/videos/clip.mp4', createdAt: 20, action: 'generated' as const, durationMs: 6000, parameters: { aspectRatio: '16:9' } }
  const trimmed = applyCanvasOperation(created, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', trimStartMs: 1000, trimEndMs: 4500, versions: [version] } })
  const node = trimmed.nodes[0] as VideoCanvasNode
  assert.deepEqual([node.trimStartMs, node.trimEndMs], [1000, 4500])
  assert.deepEqual(node.versions, [version])
  assert.throws(() => applyCanvasOperation(created, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', trimStartMs: 5000, trimEndMs: 4000 } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_trim')
  const watermark = { text: 'MonkeyAI', fontFamily: 'Arial', fontWeight: 'regular' as const, fontSize: 48, color: '#ffffff', opacity: 0.72, rotation: -30, layout: 'tiled' as const, spacing: 72, shadow: false }
  const watermarked = applyCanvasOperation(created, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', watermark } })
  assert.deepEqual((watermarked.nodes[0] as VideoCanvasNode).watermark, watermark)
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', watermark: { ...watermark, opacity: 2 } } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_watermark')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: video({ source: '../clip.mp4' }) }), (error: CanvasError) => error.reason === 'invalid_canvas_video_source')
  const clips = [{ id: 'clip-1', source: 'assets/images/frame.png', title: 'Frame', startMs: 0, durationMs: 2_000 }]
  const timeline = applyCanvasOperation(document(), { type: 'node.create', node: video({ source: undefined, empty: undefined, durationMs: 2_000, trimStartMs: undefined, trimEndMs: undefined, clips }) })
  assert.deepEqual((timeline.nodes[0] as VideoCanvasNode).clips, clips)
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', clips: [{ ...clips[0], source: '../frame.png' }] } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_clips')
})

test('watermark positions persist and reject values outside the nine-grid', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Watermark' })
  const watermark = { text: 'MonkeyAI', fontFamily: 'Arial', fontWeight: 'regular' as const, fontSize: 48, color: '#ffffff', opacity: 0.72, rotation: 0, layout: 'single' as const, spacing: 72, shadow: false }
  store.apply(location, { type: 'node.create', node: video({ watermark }) })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as VideoCanvasNode).watermark, watermark, '旧水印不要求位置字段')
  for (const position of ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const) {
    store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', watermark: { ...watermark, position } } })
    const persisted = new CanvasStore().get(location).nodes[0] as VideoCanvasNode
    assert.equal(persisted.watermark?.position, position)
    assert.equal(persisted.source, video().source)
  }
  for (const position of ['invalid', '', null, 1, {}, ['center']]) {
    assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', watermark: { ...watermark, position } } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_watermark')
  }
})

test('video color grading persists with LUT and history, validates ranges and resets without changing the source', t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Video' })
  const location = { workspace, canvasId: 'canvas-1' }
  const grading = {
    lutIntensity: 100, vibrance: 12, saturation: -20, temperature: 5, tint: 0, hue: 0,
    brightness: 0, exposure: 0, contrast: 10, blacks: 0, whites: 0, highlights: 0, shadows: 0,
    sharpen: 0, clarity: 0, smooth: 0, blur: 0, grain: 0, vignette: 0, atmosphere: 0, bloom: 0, dehaze: 0,
    lut: { name: 'Test', size: 2, domainMin: [0, 0, 0] as [number, number, number], domainMax: [1, 1, 1] as [number, number, number], data: Array(24).fill(0.5) as number[] },
  }
  store.apply(location, { type: 'node.create', node: video() })
  const version = { id: 'v1', source: 'assets/videos/clip.mp4', createdAt: 20, action: 'restored' as const, colorGrading: grading }
  store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', colorGrading: grading, versions: [version] } })
  const persisted = new CanvasStore().get(location).nodes[0] as VideoCanvasNode
  assert.deepEqual(persisted.colorGrading, grading)
  assert.deepEqual(persisted.versions, [version])
  assert.equal(persisted.source, video().source)
  const invalid = [
    { ...grading, exposure: 101 }, { ...grading, contrast: NaN }, { ...grading, sharpen: -1 },
    { ...grading, lut: { ...grading.lut, size: 65 } }, { ...grading, lut: { ...grading.lut, data: [0] } },
    { ...grading, lut: { ...grading.lut, domainMin: [1, 0, 0] } }, { ...grading, extra: 1 }, { ...grading, brightness: undefined },
  ]
  for (const colorGrading of invalid) {
    assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', colorGrading } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_color_grading')
  }
  const reset = store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', colorGrading: null } }).nodes[0] as VideoCanvasNode
  assert.equal(reset.colorGrading, undefined)
  assert.equal(reset.source, persisted.source)
})

test('video subtitles persist normalized positions, timing and history without changing the source', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Subtitles' })
  const subtitle = { id: 'subtitle-1', text: '欢迎使用\nMonkeyAI', x: .5, y: .85, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', backgroundColor: '#000000', startMs: 1000, endMs: 3000 }
  store.apply(location, { type: 'node.create', node: video({ subtitles: [subtitle] }) })
  const version = { id: 'version-1', source: video().source!, createdAt: 20, action: 'trimmed' as const, subtitles: [subtitle] }
  store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: [{ ...subtitle, x: .7 }], versions: [version], trimStartMs: 2000 } })
  const persisted = new CanvasStore().get(location).nodes[0] as VideoCanvasNode
  assert.equal(persisted.source, video().source)
  assert.equal(persisted.subtitles?.[0]?.x, .7)
  assert.equal(persisted.subtitles?.[0]?.startMs, 1000, '再次裁剪不能改写字幕的原片时间')
  assert.deepEqual(persisted.versions?.[0]?.subtitles, [subtitle])
  for (const patch of [{ x: 1.1 }, { y: NaN }, { text: ' ' }, { text: 'x'.repeat(501) }, { fontSize: 0 }, { fontWeight: 600.5 }, { color: 'red' }, { startMs: -1 }, { endMs: 1000 }, { endMs: 86_400_001 }, { extra: true }]) {
    assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: [{ ...subtitle, ...patch }] } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_subtitles')
  }
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: [subtitle, subtitle] } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_subtitles')
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: Array.from({ length: 51 }, (_, index) => ({ ...subtitle, id: `s-${index}` })) } }), (error: CanvasError) => error.reason === 'invalid_canvas_video_subtitles')
  const full = { ...subtitle, startMs: 0, endMs: undefined }
  const whole = store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: [full] } }).nodes[0] as VideoCanvasNode
  assert.equal(whole.subtitles?.[0]?.endMs, undefined)
  const removed = store.apply(location, { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', subtitles: null } }).nodes[0] as VideoCanvasNode
  assert.equal(removed.subtitles, undefined)
  assert.equal(removed.source, persisted.source)
})

test('audio nodes validate non-destructive trim ranges', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: audio() })
  const trimmed = applyCanvasOperation(created, { type: 'node.update', nodeId: 'audio-1', patch: { type: 'audio', trimStartMs: 750, trimEndMs: 4250 } })
  assert.deepEqual([(trimmed.nodes[0] as AudioCanvasNode).trimStartMs, (trimmed.nodes[0] as AudioCanvasNode).trimEndMs], [750, 4250])
  assert.throws(() => applyCanvasOperation(created, { type: 'node.update', nodeId: 'audio-1', patch: { type: 'audio', trimStartMs: 4500, trimEndMs: 4000 } }), (error: CanvasError) => error.reason === 'invalid_canvas_audio_trim')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: audio({ trimEndMs: 6000 }) }), (error: CanvasError) => error.reason === 'invalid_canvas_audio_trim')
})

test('text and media project nodes validate editable content and typed tracks', () => {
  const withText = applyCanvasOperation(document(), { type: 'node.create', node: textNode() })
  const edited = applyCanvasOperation(withText, { type: 'node.update', nodeId: 'text-1', patch: { type: 'text', content: '新标题', textAlign: 'center' } })
  assert.equal((edited.nodes[0] as TextCanvasNode).content, '新标题')
  assert.equal((edited.nodes[0] as TextCanvasNode).textAlign, 'center')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: textNode({ color: 'red' }) }), (error: CanvasError) => error.reason === 'invalid_canvas_text_style')

  const created = applyCanvasOperation(document(), { type: 'node.create', node: project() })
  assert.equal((created.nodes[0] as MediaProjectCanvasNode).tracks[0]?.clips[0]?.kind, 'video')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: project({ durationMs: 1_000 }) }), (error: CanvasError) => error.reason === 'invalid_canvas_media_project')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: project({ projectKind: 'audio', tracks: [{ id: 'video-track-1', kind: 'video', name: '视频', clips: [] }], durationMs: 0 }) }), (error: CanvasError) => error.reason === 'invalid_canvas_media_tracks')
})

test('媒体工程文字样式保存重开保留描边阴影、透明背景与独立缩放', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Text styles' })
  const style = { fontFamily: 'Inter', fontSize: 8, fontWeight: 700, color: '#ffffff', textAlign: 'center' as const, lineHeight: 1.2, letterSpacing: -10, fontStyle: 'italic' as const, textDecoration: 'underline' as const, strokeColor: '#ff0000', strokeWidth: 20, shadowColor: '#00000080', shadowOffsetX: -50, shadowOffsetY: 50, shadowBlur: 50, backgroundColor: '#11223380', scaleX: 0, scaleY: 3, x: 3.5, y: -2.5 }
  const clip = { id: 'styled-text', kind: 'text' as const, text: '字体样式', startMs: 0, durationMs: 2000, style }
  const node = project({ tracks: [{ id: 'text-track', kind: 'text', name: '文字', clips: [clip] }] })
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks, node.tracks)
  const parse = (patch: Record<string, unknown>) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...clip, style: { ...style, ...patch } }] }] } })
  for (const patch of [{ fontStyle: ['italic'] }, { fontStyle: 'oblique' }, { textDecoration: ['underline'] }, { textDecoration: 'blink' }, { strokeWidth: 21 }, { shadowBlur: 51 }, { shadowOffsetX: -51 }, { shadowOffsetY: Infinity }, { scaleX: -1 }, { scaleY: 3.1 }, { strokeColor: 'url(x)' }, { shadowColor: '#bad' }, { backgroundColor: 'red' }]) assert.throws(() => parse(patch))
  assert.doesNotThrow(() => parse({ backgroundColor: 'transparent', shadowColor: 'transparent' }))
})

test('基础蒙版保存重开保留多形状，拒绝非法坐标、数量、参数与音频', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Masks' })
  const mask = { id: 'mask', shape: 'rectangle' as const, points: [{ x: .25, y: .25 }, { x: .75, y: .75 }], feathering: 0, expansion: 0, opacity: 1, inverted: false }
  const node = project({ durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [
    { id: 'image', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 500, masks: [mask, { ...mask, id: 'ellipse', shape: 'ellipse', feathering: 10, expansion: -4, opacity: .5, inverted: true }] },
    { id: 'video', kind: 'video', source: 'assets/videos/a.mp4', startMs: 500, durationMs: 500, masks: [{ ...mask, shape: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: .5, y: 1 }] }] },
  ] }] })
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks, node.tracks)
  const parse = (masks: unknown) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [{ ...node.tracks[0]!.clips[0], masks }] }] } })
  assert.doesNotThrow(() => parse([]))
  for (const opacity of [0, 1]) for (const expansion of [-100, 100]) assert.doesNotThrow(() => parse([{ ...mask, opacity, expansion, feathering: 100 }]))
  for (const patch of [{ id: '' }, { shape: 'freehand' }, { inverted: 1 }, { feathering: -1 }, { feathering: 101 }, { expansion: Infinity }, { expansion: -101 }, { opacity: NaN }, { opacity: 1.1 }, { opacity: -1 }, { points: [] }, { points: [{ x: 0, y: 0 }] }, { points: [{ x: -1, y: 0 }, { x: 1, y: 1 }] }, { points: [{ x: 0, y: 0, extra: 1 }, { x: 1, y: 1 }] }, { extra: true }]) assert.throws(() => parse([{ ...mask, ...patch }]))
  for (const value of [null, {}, [mask, mask], Array.from({ length: 9 }, (_, i) => ({ ...mask, id: `m${i}` })), [{ ...mask, shape: 'polygon', points: mask.points }], [{ ...mask, shape: 'polygon', points: Array.from({ length: 17 }, () => ({ x: .5, y: .5 })) }]]) assert.throws(() => parse(value))
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ id: 'a', kind: 'audio', name: '音频', clips: [{ id: 'audio', kind: 'audio', source: 'assets/audio/a.wav', startMs: 0, durationMs: 1000, masks: [mask] }] }] } }))
})

test('色键保存重开保留配置与停用状态，拒绝非法颜色、范围、字段及音频文字', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Chroma key' })
  const key = { enabled: true, keyColor: { r: 0, g: 1, b: 0 }, tolerance: 0, edgeSoftness: .1, spillSuppression: .5 }
  const node = project({ durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [
    { id: 'image', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 500, chromaKey: key },
    { id: 'video', kind: 'video', source: 'assets/videos/a.mp4', startMs: 500, durationMs: 500, chromaKey: { ...key, enabled: false } },
  ] }] })
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks, node.tracks)
  const parse = (chromaKey: unknown) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [{ ...node.tracks[0]!.clips[0], chromaKey }] }] } })
  for (const value of [0, 1]) assert.doesNotThrow(() => parse({ enabled: false, keyColor: { r: value, g: value, b: value }, tolerance: value, edgeSoftness: value, spillSuppression: value }))
  for (const patch of [{ enabled: 1 }, { keyColor: '#00ff00' }, { keyColor: { r: 0, g: 1 } }, { keyColor: { r: 0, g: 1, b: 0, a: 1 } }, { keyColor: { r: -1, g: 1, b: 0 } }, { keyColor: { r: 0, g: NaN, b: 0 } }, { tolerance: -.01 }, { tolerance: 1.01 }, { tolerance: Infinity }, { edgeSoftness: '0.1' }, { spillSuppression: NaN }, { extra: true }]) assert.throws(() => parse({ ...key, ...patch }))
  for (const value of [null, [], {}]) assert.throws(() => parse(value))
  const audio = { id: 'audio', kind: 'audio', source: 'assets/audio/a.wav', startMs: 0, durationMs: 1000 }
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ id: 'a', kind: 'audio', name: '音频', clips: [{ ...audio, chromaKey: key }] }] } }))
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ id: 't', kind: 'text', name: '文字', clips: [{ id: 'text', kind: 'text', text: 'HI', startMs: 0, durationMs: 1000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0 }, chromaKey: key }] }] } }))
})

test('混合模式与独立不透明度在图像及文字保存重开后保留，拒绝未支持模式和音频', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Blending' })
  const node = project({ durationMs: 1000, tracks: [
    { id: 'v', kind: 'video', name: '画面', clips: [{ id: 'visual', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 1000, blendMode: 'multiply', blendOpacity: 35 }] },
    { id: 't', kind: 'text', name: '文字', clips: [{ id: 'text', kind: 'text', text: 'HI', startMs: 0, durationMs: 1000, blendMode: 'screen', blendOpacity: 0, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0 } }] },
  ] })
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks, node.tracks)
  for (const track of node.tracks) {
    const parse = (patch: Record<string, unknown>) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...track, clips: [{ ...track.clips[0], ...patch }] }] } })
    for (const blendMode of MEDIA_PROJECT_BLEND_MODES) assert.doesNotThrow(() => parse({ blendMode }))
    for (const blendOpacity of [0, 50, 100]) assert.doesNotThrow(() => parse({ blendOpacity }))
    for (const patch of [{ blendMode: 'hue' }, { blendMode: ['screen'] }, { blendMode: null }, { blendOpacity: -1 }, { blendOpacity: 101 }, { blendOpacity: NaN }, { blendOpacity: Infinity }, { blendOpacity: '50' }, { blendOpacity: null }]) assert.throws(() => parse(patch))
  }
  const audio = project({ projectKind: 'audio', durationMs: 1000, tracks: [{ id: 'a', kind: 'audio', name: '音频', clips: [{ id: 'audio', kind: 'audio', source: 'assets/audio/a.wav', startMs: 0, durationMs: 1000 }] }] })
  assert.doesNotThrow(() => parseCanvasOperation({ type: 'node.create', node: audio }))
  for (const blend of [{ blendMode: 'screen' as const }, { blendOpacity: 50 }]) assert.throws(() => parseCanvasOperation({ type: 'node.create', node: { ...audio, tracks: [{ ...audio.tracks[0]!, clips: [{ ...audio.tracks[0]!.clips[0]!, ...blend }] }] } }))
})

test('media project visual adjustments persist and reject invalid or audio-only transforms', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Adjustments' })
  const transform = { x: .25, y: .75, scaleX: 1.5, scaleY: .5, rotation: 30, opacity: .4, fitMode: 'cover' as const, borderRadius: 48, crop: { x: .25, y: .1, width: .5, height: .8 } }
  const colorGrading = {
    lutIntensity: 100, vibrance: 0, saturation: -30, temperature: 20, tint: 0, hue: 0,
    brightness: -50, exposure: 0, contrast: 10, blacks: 0, whites: 0, highlights: 0, shadows: 0,
    sharpen: 0, clarity: 0, smooth: 0, blur: 0, grain: 0, vignette: 0, atmosphere: 0, bloom: 0, dehaze: 0,
  }
  const node = project()
  const clip = { ...node.tracks[0]!.clips[0]!, transform, colorGrading, effects: [{ kind: 'brightness' as const, intensity: 0 }] }
  node.tracks[0]!.clips = [clip]
  store.apply(location, { type: 'node.create', node })
  const persisted = new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode
  assert.deepEqual(persisted.tracks[0]!.clips[0], clip, '保存重开必须保留变换、负向调色及零强度效果')
  for (const patch of [{ x: NaN }, { scaleX: -1 }, { scaleY: 3.1 }, { rotation: 181 }, { opacity: 2 }, { fitMode: 'invalid' }, { borderRadius: -1 }, { borderRadius: 201 }, { borderRadius: NaN }, { crop: null }, { crop: { x: 0, y: 0, width: 0, height: 1 } }, { crop: { x: -1, y: 0, width: .5, height: 1 } }, { crop: { x: .6, y: 0, width: .5, height: 1 } }, { crop: { x: 0, y: NaN, width: .5, height: 1 } }, { crop: { x: 0, y: 0, width: .04, height: 1 } }, { crop: { x: 0, y: 0, width: 1, height: 1, extra: 1 } }, { extra: 1 }]) {
    assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...clip, transform: { ...transform, ...patch } }] }] } }))
  }
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...clip, colorGrading: { ...colorGrading, brightness: -101 } }] }] } }))
  for (const fields of [{ transform }, { colorGrading }]) {
    assert.throws(() => parseCanvasOperation({ type: 'node.create', node: project({ projectKind: 'audio', tracks: [{ id: 'a', kind: 'audio', name: '音频', clips: [{ id: 'clip', kind: 'audio', source: 'assets/audio/a.wav', startMs: 0, durationMs: 2000, ...fields }] }] }) }))
  }
})

test('媒体工程速度、倒放、曲线和定格保存重开不丢失，并校验参数边界', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Speed' })
  const ramp = { originalDuration: 4, pitchCorrection: true, keyframes: [{ id: 'point-1', time: 0, speed: 2, easing: 'linear' as const }, { id: 'point-2', time: 4, speed: 2, easing: 'linear' as const }], freezeFrames: [{ id: 'freeze-1', startTime: 1, sourceTime: 2, duration: 2 }] }
  const node = project({ durationMs: 4000 })
  const clip = { ...node.tracks[0]!.clips[0]!, durationMs: 4000, speed: 2, reversed: true, sourceStartMs: 500, sourceEndMs: 4500, speedRamp: ramp }
  node.tracks[0]!.clips = [clip]
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks[0]!.clips[0], clip)
  const parse = (patch: Record<string, unknown>) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...clip, ...patch }] }] } })
  for (const speed of [.1, .25, 1, 20, 100]) assert.doesNotThrow(() => parse({ speed }))
  for (const speed of [0, .09, 101, NaN, Infinity, '2', null]) assert.throws(() => parse({ speed }))
  assert.throws(() => parse({ reversed: 'false' }))
  for (const patch of [{ originalDuration: 0 }, { originalDuration: NaN }, { pitchCorrection: 'true' }, { keyframes: {} }, { extra: 1 }, { freezeFrames: [{ ...ramp.freezeFrames[0], duration: 0 }] }, { freezeFrames: [{ ...ramp.freezeFrames[0], sourceTime: 5 }] }]) assert.throws(() => parse({ speedRamp: { ...ramp, ...patch } }))
  for (const patch of [{ time: -1 }, { time: 5 }, { speed: 0 }, { speed: 21 }, { speed: Infinity }, { easing: 'invalid' }, { extra: 1 }]) assert.throws(() => parse({ speedRamp: { ...ramp, keyframes: [{ ...ramp.keyframes[0], ...patch }] } }))
  assert.throws(() => parse({ speedRamp: { ...ramp, keyframes: [ramp.keyframes[0], ramp.keyframes[0]] } }))
  assert.throws(() => parse({ stabilization: { enabled: true } }), '暂缓能力不能持久化为已经生效')
  assert.doesNotThrow(() => parseCanvasOperation({ type: 'node.create', node: project({ id: 'audio-project', projectKind: 'audio', durationMs: 4000, tracks: [{ id: 'a', kind: 'audio', name: '分离音频', clips: [{ ...clip, kind: 'audio', source: 'assets/videos/clip.mp4' }] }] }) }), '分离音频可以引用同一视频素材并保留速度数据')
})

test('媒体工程音量点保存重开不丢失，并拒绝越界、重复和图片上的音量线', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Volume' })
  const node = project({ projectKind: 'audio', durationMs: 30_000, tracks: [{ id: 'a', kind: 'audio', name: '音频', clips: [{ id: 'music', kind: 'audio', source: 'assets/audio/a.wav', startMs: 0, durationMs: 30_000, volume: 1, volumeKeyframes: [{ id: 'pin', timeMs: 8_000, volume: 1 }, { id: 'down', timeMs: 12_000, volume: .2 }] }] }] })
  store.apply(location, { type: 'node.create', node })
  assert.deepEqual((new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode).tracks[0]!.clips[0], node.tracks[0]!.clips[0])
  const clip = node.tracks[0]!.clips[0]!
  if (clip.kind !== 'audio') throw new Error('fixture must be an audio clip')
  const points = clip.volumeKeyframes
  if (!points || points.length === 0) throw new Error('fixture must include a volume point')
  const point = points[0]!
  const parse = (patch: Record<string, unknown>) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...clip, ...patch }] }] } })
  for (const volumeKeyframes of [[{ ...point, timeMs: -1 }], [{ ...point, timeMs: 30_001 }], [{ ...point, volume: 2.1 }], [point, point], { id: 'x' }]) assert.throws(() => parse({ volumeKeyframes }))
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: project({ id: 'image-volume', durationMs: 1_000, tracks: [{ id: 'v', kind: 'video', name: '画面', clips: [{ id: 'image', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 1_000, volumeKeyframes: [{ id: 'pin', timeMs: 0, volume: 1 }] }] }] }) }))
})

test('media project effect parameters persist and validate per effect kind', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Effects' })
  const node = project()
  const effect = { kind: 'shadow' as const, intensity: .5, enabled: false, params: { offsetX: -20, offsetY: 0, blur: 0, opacity: 25 } }
  node.tracks[0]!.clips = [{ ...node.tracks[0]!.clips[0]!, effects: [effect] } as typeof node.tracks[0]['clips'][number]]
  store.apply(location, { type: 'node.create', node })
  const persisted = new CanvasStore().get(location).nodes[0] as MediaProjectCanvasNode
  assert.deepEqual(persisted.tracks, node.tracks)
  const parseEffect = (value: unknown) => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'media-project', tracks: [{ ...node.tracks[0], clips: [{ ...node.tracks[0]!.clips[0], effects: [value] }] }] } })
  for (const [kind, definitions] of Object.entries(MEDIA_PROJECT_EFFECT_PARAMETERS)) {
    const params = Object.fromEntries(Object.entries(definitions).map(([key, range]) => [key, range.default]))
    assert.doesNotThrow(() => parseEffect({ kind, intensity: 1, enabled: true, params }))
    for (const [key, range] of Object.entries(definitions)) {
      for (const value of [range.min, range.max]) assert.doesNotThrow(() => parseEffect({ kind, intensity: 1, params: { [key]: value } }))
      for (const value of [NaN, Infinity, range.min - 1, range.max + 1, '1', null]) assert.throws(() => parseEffect({ kind, intensity: 1, params: { [key]: value } }))
    }
  }
  for (const patch of [{ enabled: 'false' }, { enabled: null }, { params: null }, { params: [] }, { params: { angle: 10 } }, { params: { extra: 1 } }, { params: { constructor: 1 } }, { params: { toString: 1 } }, { params: JSON.parse('{"__proto__":1}') }]) assert.throws(() => parseEffect({ ...effect, ...patch }))
})

test('image nodes accept controlled preview paths', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: image() })
  const previewed = applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', preview: 'previews/image-1.png' } })
  assert.equal((previewed.nodes[0] as ImageCanvasNode).preview, 'previews/image-1.png')
  assert.throws(() => applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', preview: '../secret.png' } }), (error: CanvasError) => error.reason === 'invalid_canvas_preview')
})

test('composite images keep an internal preview, a canvas asset, and a visible project output', (t) => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const data = Buffer.from([0xff, 0xd8, 0xff, 0x00])

  const preview = store.savePreview({ workspace, canvasId: 'canvas-1' }, 'html-1', 'jpg', data)
  const composite = store.saveCompositeImage({ workspace, canvasId: 'canvas-1' }, 'composite-1', 'jpg', data)

  assert.equal(preview.relativePath, 'previews/html-1.jpg')
  assert.equal(composite.source, 'assets/images/composite-1.jpg')
  assert.equal(composite.outputRelativePath, 'outputs/poster-composit.jpg')
  assert.deepEqual(readFileSync(preview.absolutePath), data)
  assert.deepEqual(readFileSync(composite.absolutePath), data)
  assert.deepEqual(readFileSync(composite.outputAbsolutePath), data)
})

test('composite export syncs through a writable handle so Windows does not reject it', t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const flags = new Map<number, string>()
  // Windows 的 FlushFileBuffers 拒绝只读句柄；按真实行为让只读 fd 的 fsync 报 EPERM。
  const original = fs.openSync
  const originalSync = fs.fsyncSync
  const open = t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const fd = original(...args)
    flags.set(fd, String(args[1]))
    return fd
  })
  const sync = t.mock.method(fs, 'fsyncSync', (fd: number) => {
    if (!/[+wa]/.test(flags.get(fd) ?? 'r')) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' })
    originalSync(fd)
  })
  syncBuiltinESMExports()
  try {
    const data = Buffer.from([0xff, 0xd8, 0xff, 0x00])
    const saved = store.saveCompositeImage({ workspace, canvasId: 'canvas-1' }, 'composite-1', 'jpg', data)
    assert.deepEqual(readFileSync(saved.outputAbsolutePath), data)
  } finally {
    open.mock.restore(); sync.mock.restore(); syncBuiltinESMExports()
  }
})

test('failed composite export sync preserves the existing output and cleans up its temporary file', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const original = Buffer.from([0xff, 0xd8, 0xff, 0x00])
  const saved = store.saveCompositeImage(location, 'composite-1', 'jpg', original)
  const originalSync = fs.fsyncSync
  const failure = Object.assign(new Error('EIO: input/output error, fsync'), { code: 'EIO' })
  let fileSyncs = 0
  const sync = t.mock.method(fs, 'fsyncSync', (fd: number) => {
    // 先写画布资源，再同步导出临时文件；只让后者失败。
    if (fs.fstatSync(fd).isFile() && ++fileSyncs === 2) throw failure
    originalSync(fd)
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => store.saveCompositeImage(location, 'composite-1', 'jpg', Buffer.from([0xff, 0xd8, 0xff, 0x01])), error => error === failure)
    assert.equal(fileSyncs, 2)
    assert.deepEqual(readFileSync(saved.outputAbsolutePath), original)
    assert.deepEqual(readdirSync(join(workspace, 'outputs')), ['poster-composit.jpg'])
  } finally {
    sync.mock.restore()
    syncBuiltinESMExports()
  }
})

test('composite exports remain independent and update atomically on recomposition', t => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const original = Buffer.from([0xff, 0xd8, 0xff, 0x00])
  const first = store.saveCompositeImage(location, 'composite-1', 'jpg', original)
  assert.notEqual(statSync(first.absolutePath).ino, statSync(first.outputAbsolutePath).ino, 'export is not a hard link')
  writeFileSync(first.outputAbsolutePath, 'edited export')
  assert.deepEqual(readFileSync(first.absolutePath), original, 'editing an export cannot corrupt the canvas asset')
  writeFileSync(first.absolutePath, 'edited canvas')
  assert.equal(readFileSync(first.outputAbsolutePath, 'utf8'), 'edited export', 'editing the canvas cannot overwrite an export')

  const updated = Buffer.from([0xff, 0xd8, 0xff, 0x01])
  const second = store.saveCompositeImage(location, 'composite-1', 'jpg', updated)
  assert.equal(second.outputAbsolutePath, first.outputAbsolutePath)
  assert.deepEqual(readFileSync(second.absolutePath), updated)
  assert.deepEqual(readFileSync(second.outputAbsolutePath), updated)
  assert.deepEqual(readdirSync(join(workspace, 'outputs')), ['poster-composit.jpg'], 'no temporary or extra output files remain')
  rmSync(second.outputAbsolutePath)
  assert.deepEqual(readFileSync(second.absolutePath), updated, 'deleting the export leaves the canvas intact')
})

test('jury reviews use independent three-round cycles for repeated work on one node', (t) => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })

  const first = store.saveReview(location, 'html-1', 1, { round: 1 })
  assert.match(first, /html-1-cycle-1-round-1\.json$/)
  assert.equal(store.reviewExists(location, 'html-1', 1), true)
  const second = store.saveReview(location, 'html-1', 2, { round: 2 })
  assert.match(second, /html-1-cycle-1-round-2\.json$/)
  assert.throws(() => store.saveReview(location, 'html-1', 2, {}), (error: CanvasError) => error.reason === 'design_jury_round_exists')

  const nextTask = store.saveReview(location, 'html-1', 1, { round: 1 })
  assert.match(nextTask, /html-1-cycle-2-round-1\.json$/)
  assert.notEqual(nextTask, first)
  assert.equal(store.reviewExists(location, 'html-1', 2), false)
  assert.match(store.saveReview(location, 'html-1', 2, { round: 2 }), /html-1-cycle-2-round-2\.json$/)
})

test('jury review cycles continue from legacy per-node review files', (t) => {
  const { workspace, store } = fixture(t)
  const location = { workspace, canvasId: 'canvas-1' }
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const reviews = join(workspace, '.monkeyai', 'design', 'canvas-1', 'reviews')
  writeFileSync(join(reviews, 'html-1-round-1.json'), '{}')
  assert.equal(store.reviewExists(location, 'html-1', 1), true)
  assert.match(store.saveReview(location, 'html-1', 2, {}), /html-1-round-2\.json$/)
  assert.match(store.saveReview(location, 'html-1', 1, {}), /html-1-cycle-2-round-1\.json$/)
})

test('canvas validation rejects invalid paths, dimensions, duplicates, and type changes', () => {
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: image({ source: '../secret.png' }) }), (error: CanvasError) => error.reason === 'invalid_canvas_image_source')
  assert.throws(() => parseCanvasOperation({ type: 'node.create', node: html({ entry: 'artifacts/other/index.html' }) }), (error: CanvasError) => error.reason === 'invalid_canvas_html_entry')
  assert.throws(() => parseCanvasOperation({ type: 'node.resize', nodeId: 'x', width: 0, height: 10 }), (error: CanvasError) => error.reason === 'invalid_canvas_node_width')
  const created = applyCanvasOperation(document(), { type: 'node.create', node: image() })
  assert.throws(() => applyCanvasOperation(created, { type: 'node.create', node: image() }), (error: CanvasError) => error.reason === 'canvas_node_exists')
  assert.throws(() => applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'html', entry: 'artifacts/image-1/index.html' } }), (error: CanvasError) => error.reason === 'canvas_node_type_mismatch')
})

test('locked canvas nodes reject mutation and deletion', () => {
  const created = applyCanvasOperation(document(), { type: 'node.create', node: image({ locked: true }) })
  for (const operation of [
    { type: 'node.move', nodeId: 'image-1', x: 1, y: 1 },
    { type: 'node.delete', nodeId: 'image-1' },
  ] as const) assert.throws(() => applyCanvasOperation(created, operation), (error: CanvasError) => error.reason === 'canvas_node_locked')
  const unlocked = applyCanvasOperation(created, { type: 'node.update', nodeId: 'image-1', patch: { type: 'image', locked: false } })
  assert.equal(unlocked.nodes[0]?.locked, false)
})

test('canvas document parser rejects duplicate ids and unknown versions', () => {
  assert.throws(() => parseCanvasDocument({ ...document(), schemaVersion: 2 }), (error: CanvasError) => error.reason === 'canvas_document_unsupported')
  assert.throws(() => parseCanvasDocument({ ...document(), nodes: [image(), image()] }), (error: CanvasError) => error.reason === 'canvas_node_exists')
})

test('canvas store creates the controlled layout and persists operations', (t) => {
  const { workspace, store } = fixture(t)
  const created = store.create(workspace, { id: 'canvas-1', title: 'Example', now: 100 })
  assert.equal(created.id, 'canvas-1')
  const updated = store.apply({ workspace, canvasId: 'canvas-1' }, { type: 'node.create', node: html() }, 200)
  assert.equal(updated.nodes.length, 1)
  assert.deepEqual(store.get({ workspace, canvasId: 'canvas-1' }), updated)
  const onDisk = JSON.parse(readFileSync(join(workspace, '.monkeyai', 'design', 'canvas-1', 'canvas.json'), 'utf8'))
  assert.equal(onDisk.updatedAt, 200)
})

test('canvas store imports workspace videos into controlled video assets', (t) => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Video' })
  const bytes = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])
  writeFileSync(join(workspace, 'generated.mp4'), bytes)
  const imported = store.importVideo({ workspace, canvasId: 'canvas-1' }, 'generated.mp4')
  assert.match(imported.source, /^assets\/videos\/[a-f0-9-]+\.mp4$/)
  assert.deepEqual(readFileSync(imported.absolutePath), bytes)
  assert.throws(() => store.importVideo({ workspace, canvasId: 'canvas-1' }, '../outside.mp4'), (error: CanvasError) => error.reason === 'invalid_canvas_video_source')
})

test('canvas store imports workspace images into one HTML artifact without escaping its boundary', (t) => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  store.apply({ workspace, canvasId: 'canvas-1' }, { type: 'node.create', node: html() })
  const source = join(workspace, 'poster-background.png')
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  writeFileSync(source, bytes)

  const imported = store.importHtmlArtifactAsset({ workspace, canvasId: 'canvas-1' }, 'html-1', 'poster-background.png')
  assert.match(imported.relativePath, /^assets\/[a-f0-9-]+\.png$/)
  assert.equal(existsSync(imported.absolutePath), true)
  assert.deepEqual(readFileSync(imported.absolutePath), bytes)
  const replacement = join(workspace, 'replacement.png')
  const replacementBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])
  writeFileSync(replacement, replacementBytes)
  store.replaceHtmlArtifactAsset({ workspace, canvasId: 'canvas-1' }, 'html-1', imported.relativePath, 'replacement.png')
  assert.deepEqual(readFileSync(imported.absolutePath), replacementBytes)
  assert.throws(() => store.htmlArtifactAsset({ workspace, canvasId: 'canvas-1' }, 'html-1', '../canvas.json'), (error: CanvasError) => error.reason === 'invalid_canvas_artifact_asset')
  assert.throws(
    () => store.importHtmlArtifactAsset({ workspace, canvasId: 'canvas-1' }, 'html-1', '../outside.png'),
    (error: CanvasError) => error.reason === 'invalid_canvas_artifact_asset',
  )
})

test('canvas store atomically updates an HTML artifact entry', (t) => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'Poster' })
  const location = { workspace, canvasId: 'canvas-1' }
  store.apply(location, { type: 'node.create', node: html() })
  const content = '<!doctype html><html><body><img src="assets/poster.png" style="width:320px"></body></html>'
  const entry = store.updateHtmlArtifact(location, 'html-1', content)
  assert.equal(readFileSync(entry, 'utf8'), content)
  assert.equal(store.commitHtmlArtifact(location, 'html-1'), entry)
})

test('HTML optimistic saves compare the actual file and preserve uncommitted Agent writes', t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'HTML conflict' })
  const location = { workspace, canvasId: 'canvas-1' }
  store.apply(location, { type: 'node.create', node: html() })
  const original = '<!doctype html><p>original</p>'
  const agent = '<!doctype html><p>Agent update</p>'
  const entry = store.updateHtmlArtifact(location, 'html-1', original)
  const revision = store.get(location).updatedAt
  writeFileSync(entry, agent)
  assert.equal(store.get(location).updatedAt, revision, '直接文件写入尚未 commit，不改变画布版本')
  assert.throws(() => store.updateHtmlArtifact(location, 'html-1', '<p>stale editor</p>', original), (error: CanvasError) => error.reason === 'canvas_html_content_conflict')
  assert.equal(readFileSync(entry, 'utf8'), agent)
  assert.equal(store.get(location).updatedAt, revision)
  store.updateHtmlArtifact(location, 'html-1', '<p>fresh editor</p>', agent)
  assert.equal(readFileSync(entry, 'utf8'), '<p>fresh editor</p>')
})

test('HTML updates and direct-file commits enforce the same UTF-8 byte budget', t => {
  const { workspace, store } = fixture(t)
  store.create(workspace, { id: 'canvas-1', title: 'HTML' })
  const location = { workspace, canvasId: 'canvas-1' }
  const content = 'x'.repeat(MAX_HTML_ARTIFACT_BYTES)
  const entry = store.updateHtmlArtifact(location, 'html-1', content)
  assert.equal(store.commitHtmlArtifact(location, 'html-1'), entry)
  const tooLarge = (error: CanvasError) => error.reason === 'canvas_html_too_large'
  assert.throws(() => store.updateHtmlArtifact(location, 'html-1', `${content}中`), tooLarge)
  assert.equal(readFileSync(entry, 'utf8'), content, 'invalid updates preserve the existing page')
  writeFileSync(entry, `${content}x`)
  assert.throws(() => store.commitHtmlArtifact(location, 'html-1'), tooLarge)
})

test('canvas store refuses symbolic-link storage roots', (t) => {
  if (process.platform === 'win32') return
  const { workspace, store } = fixture(t)
  const outside = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  symlinkSync(outside, join(workspace, '.monkeyai'))
  assert.throws(() => store.create(workspace, { id: 'canvas-1', title: 'Unsafe' }), (error: CanvasError) => error.reason === 'canvas_storage_unsafe')
})
