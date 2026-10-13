import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AudioCanvasNode, CanvasDocument, HtmlCanvasNode, ImageCanvasNode, MediaProjectCanvasNode, TextCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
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

test('canvas store refuses symbolic-link storage roots', (t) => {
  if (process.platform === 'win32') return
  const { workspace, store } = fixture(t)
  const outside = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  symlinkSync(outside, join(workspace, '.monkeyai'))
  assert.throws(() => store.create(workspace, { id: 'canvas-1', title: 'Unsafe' }), (error: CanvasError) => error.reason === 'canvas_storage_unsafe')
})
