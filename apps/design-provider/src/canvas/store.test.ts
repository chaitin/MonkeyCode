import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AudioCanvasNode, CanvasDocument, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, TextCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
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
