import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { CanvasStore } from './store.ts'
import { MediaArtifactStore } from '../media/artifacts.ts'
import type { DesignSessions } from '../sessions.ts'
import { DesignCanvasService } from './service.ts'

test('web prototype and slide deck previews cannot create a composite poster', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-composite-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Prototype' })
  for (const designType of ['prototype', 'slide_deck'] as const) {
    const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType, styleDecision: 'selected' } }) } as unknown as DesignSessions
    const canvas = new DesignCanvasService(sessions, canvases)
    const html = await canvas.createHtml('session', { title: designType, ...(designType === 'slide_deck' ? { slideIndex: 1 } : {}) })
    await assert.rejects(canvas.previewTarget('session', html.node.id, ['other']), /canvas_composite_not_allowed/)
    const preview = await canvas.previewTarget('session', html.node.id)
    assert.equal(preview.path.endsWith('/index.html'), true)
    assert.equal('layers' in preview, false)
  }
  const posterSessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const poster = new DesignCanvasService(posterSessions, canvases)
  const html = await poster.createHtml('session', { title: 'poster text' })
  await assert.rejects(poster.previewTarget('session', html.node.id, ['missing']), (error: Error) => !error.message.includes('canvas_composite_not_allowed'))
})

test('an initial poster requires an aligned image background and transparent HTML text layer', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'poster-layer-gate-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Poster' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image', initialArtifactType: 'poster' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)

  await assert.rejects(canvas.createHtml('session', { title: 'Flattened poster', width: 1080, height: 1440 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'poster_text_layer_required')
  await assert.rejects(canvas.createHtml('session', { title: 'Text', width: 1080, height: 1440, passThrough: true }), (error: { data?: { reason?: string } }) => error.data?.reason === 'poster_background_required')

  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', title: 'Poster background', width: 1080, height: 1440 })
  const text = await canvas.createHtml('session', { title: 'Poster text', width: 1080, height: 1440, passThrough: true })
  assert.equal(text.node.passThrough, true)
  writeFileSync(join(text.artifactPath, 'index.html'), '<!doctype html><style>html,body{background:transparent}</style><h1>真实文字</h1>')
  canvases.apply({ workspace, canvasId: 'test-canvas' }, { type: 'node.delete', nodeId: background.node.id })
  await assert.rejects(canvas.commitHtml('session', text.node.id), (error: { data?: { reason?: string } }) => error.data?.reason === 'poster_background_required')
  await canvas.createImage('session', { sourcePath: 'background.svg', title: 'Replacement background', width: 1080, height: 1440 })
  const committed = await canvas.commitHtml('session', text.node.id)
  assert.equal(committed.document.nodes.find(node => node.id === text.node.id)?.type, 'html')
})

test('a new web prototype cannot be created before a user style decision', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'prototype-style-gate-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Prototype' })
  const design: { canvasId: string; designType: 'prototype'; styleDecision?: 'selected' | 'skipped' } = { canvasId: 'test-canvas', designType: 'prototype' }
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: design }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  await assert.rejects(canvas.createHtml('session', { title: 'Too early' }), (error: { data?: { reason?: string } }) => error.data?.reason === 'prototype_style_choice_required')
  assert.equal(canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.length, 0)
  design.styleDecision = 'skipped'
  await assert.rejects(canvas.createHtml('session', { title: 'Prototype with slide index', slideIndex: 1 }), /invalid_canvas_slide_index/)
  const html = await canvas.createHtml('session', { title: 'Allowed after skip' })
  assert.equal(html.node.type, 'html')
})

test('web prototype pages are automatically laid out side by side', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'prototype-layout-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Prototype' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'prototype', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const home = await canvas.createHtml('session', { title: '首页', x: 500, y: 300, width: 1440, height: 900 })
  const detail = await canvas.createHtml('session', { title: '详情页', x: 0, y: 500, width: 1200, height: 900 })
  const checkout = await canvas.createHtml('session', { title: '结算页', x: 0, y: 500, width: 1440, height: 900 })
  assert.deepEqual([home.node.x, detail.node.x, checkout.node.x], [0, 1440 + 48, 1440 + 48 + 1200 + 48])
  assert.deepEqual([home.node.y, detail.node.y, checkout.node.y], [0, 0, 0])
})

test('web prototypes reject duplicate committed pages unless explicitly requested', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'prototype-duplicate-page-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Prototype' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'prototype', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const home = await canvas.createHtml('session', { title: '首页' })
  writeFileSync(join(home.artifactPath, 'index.html'), '<!doctype html><main><h1>首页</h1><p>内容</p></main>')
  await canvas.commitHtml('session', home.node.id)

  const duplicate = await canvas.createHtml('session', { title: '重复页' })
  writeFileSync(join(duplicate.artifactPath, 'index.html'), '<!doctype html>\n<!-- copied -->\n<main> <h1>首页</h1> <p>内容</p> </main>')
  await assert.rejects(canvas.commitHtml('session', duplicate.node.id), (error: { data?: { reason?: string } }) => error.data?.reason === 'duplicate_prototype_html')
  const duplicateNode = canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.find(node => node.id === duplicate.node.id)
  assert.equal(duplicateNode?.type, 'html')
  await canvas.commitHtml('session', duplicate.node.id, true)

  const detail = await canvas.createHtml('session', { title: '详情页' })
  writeFileSync(join(detail.artifactPath, 'index.html'), '<!doctype html><main><h1>详情页</h1><button>立即购买</button></main>')
  await canvas.commitHtml('session', detail.node.id)
})

test('a new slide deck cannot be created before a user style decision', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'slide-style-gate-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Deck' })
  const design: { canvasId: string; designType: 'slide_deck'; styleDecision?: 'selected' | 'skipped' } = { canvasId: 'test-canvas', designType: 'slide_deck' }
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: design }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  await assert.rejects(canvas.createHtml('session', { title: 'Cover', slideIndex: 1 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'slide_style_choice_required')
  assert.equal(canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.length, 0)
  design.styleDecision = 'skipped'
  const html = await canvas.createHtml('session', { title: 'Cover', slideIndex: 1 })
  assert.equal(html.node.slideIndex, 1)
})

test('slide deck html nodes keep unique slide indexes and recover omitted indexes', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-slide-index-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Deck' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'slide_deck', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  await assert.rejects(canvas.createHtml('session', { title: 'Invalid', slideIndex: 0 }), /invalid_canvas_slide_index/)
  const cover = await canvas.createHtml('session', { title: 'Cover', x: 0, y: 0 })
  assert.equal(cover.node.slideIndex, 1)
  assert.equal(cover.node.draft, true)
  assert.equal(cover.node.x, 0)
  assert.equal(cover.node.y, 0)
  const second = await canvas.createHtml('session', { title: 'Agenda', slideIndex: 2, x: 0, y: 0 })
  assert.equal(second.node.x, 1920 + 48)
  assert.equal(second.node.y, 0)
  await assert.rejects(canvas.createHtml('session', { title: 'Duplicate', slideIndex: 1 }), /duplicate_canvas_slide_index/)
  await assert.rejects(canvas.preparePptx('session'), (error: { data?: { reason?: string } }) => error.data?.reason === 'pptx_slide_not_committed')
  writeFileSync(join(cover.artifactPath, 'index.html'), '<h1>封面</h1>')
  writeFileSync(join(second.artifactPath, 'index.html'), '<h1>目录</h1>')
  const committedCover = await canvas.commitHtml('session', cover.node.id)
  const committedNode = committedCover.document.nodes.find(node => node.id === cover.node.id)
  const pendingNode = committedCover.document.nodes.find(node => node.id === second.node.id)
  assert.equal(committedNode?.type === 'html' ? committedNode.draft : undefined, false)
  assert.equal(pendingNode?.type === 'html' ? pendingNode.draft : undefined, true)
  await assert.rejects(canvas.preparePptx('session'), (error: { data?: { reason?: string } }) => error.data?.reason === 'pptx_slide_not_committed')
  await canvas.commitHtml('session', second.node.id)
  const prepared = await canvas.preparePptx('session')
  assert.equal(prepared.slideCount, 2)
  const exportRequest = await canvas.preparePptxExport('session')
  assert.equal(exportRequest.outputPath, 'presentation.pptx')
  assert.equal(exportRequest.slideCount, 2)
  assert.match(exportRequest.manifestPath, /^\.monkeyai\/design\/test-canvas\/slide-manifest\.json$/)
  const manifest = JSON.parse(readFileSync(prepared.manifestPath, 'utf8')) as { slides: Array<{ slide_index: number; artifact_path: string }> }
  assert.deepEqual(manifest.slides.map(slide => slide.slide_index), [1, 2])
  assert.equal(realpathSync(manifest.slides[0]!.artifact_path), realpathSync(cover.artifactPath))
})

test('grid slices a canvas SVG into aligned independent image nodes beside the source', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-grid-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Grid' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>'
  writeFileSync(join(workspace, 'source.svg'), svg)
  const original = (await canvas.createImage('session', { sourcePath: 'source.svg', width: 120, height: 80, x: 10, y: 20 })).node
  await assert.rejects(new MediaArtifactStore(sessions).read('session', `.monkeyai/design/test-canvas/${original.source}`), /invalid_media_source/)
  const result = await canvas.sliceImage('session', original.id, [0.25], [0.5])
  assert.equal(result.document.nodes.length, 5)
  assert.equal(result.operation.type, 'node.batch')
  assert.deepEqual(result.nodes.map(node => ({ x: node.x, y: node.y, width: node.width, height: node.height })), [
    { x: 162, y: 20, width: 30, height: 40 }, { x: 204, y: 20, width: 90, height: 40 },
    { x: 162, y: 72, width: 30, height: 40 }, { x: 204, y: 72, width: 90, height: 40 },
  ])
  for (const node of result.nodes) {
    const target = await canvas.imageTarget('session', node.id)
    const image = await new MediaArtifactStore(sessions).read('session', target.sourcePath)
    assert.equal((await sharp(image.data).metadata()).format, 'png')
  }
  assert.equal(result.document.nodes[0]?.id, original.id)
})
