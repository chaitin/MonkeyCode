/**
 * [INPUT]: 依赖画布工具、存储、媒体资源、Sharp 与注入的目录预览请求。
 * [OUTPUT]: 校验合成失败及重试后保存的用户标题。验证画布布局、类型约束、媒体格式保留与品牌素材多层合成的位置尺寸。
 * [POS]: 画布服务的行为回归；本地资源落盘，远程预览使用局部请求夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomFillSync } from 'node:crypto'
import { join } from 'node:path'
import sharp from 'sharp'
import { CANVAS_EXPORT_CHUNK_BYTES, DESIGN_CANVAS_CHANGED, type CanvasMediaResponse, type HtmlCanvasNode } from '@monkeyai/protocol'
import { MAX_HTML_ARTIFACT_BYTES } from '@monkeyai/protocol/html-artifact'
import { CANVAS_TOOLS, CanvasTools, canvasToolsForDesignType } from './tools.ts'
import { CanvasStore } from './store.ts'
import { MediaArtifactStore } from '../media/artifacts.ts'
import type { DesignSessions } from '../sessions.ts'
import { DesignCanvasService } from './service.ts'

test('HTML tool schemas hide deck-only parameters and instructions outside PPT sessions', () => {
  const original = structuredClone(CANVAS_TOOLS)
  for (const designType of ['prototype', 'image', 'video'] as const) {
    const tools = canvasToolsForDesignType(designType)
    assert.deepEqual(tools.map(tool => tool.name), CANVAS_TOOLS.map(tool => tool.name))
    const html = tools.find(tool => tool.name === 'canvas_create_html')!
    assert.equal(html.inputSchema.additionalProperties, false)
    assert.equal(Object.hasOwn(html.inputSchema.properties!, 'slide_index'), true, 'every session can declare a page order')
    assert.equal(Object.hasOwn(html.inputSchema.properties!, 'style_source'), false)
    assert.doesNotMatch(JSON.stringify(html), /style_source|edit-existing-deck|EDIT_PLAN/)
    assert.doesNotMatch(JSON.stringify(html), /PPTX 页序。slide_deck 必填且唯一/, 'deck-only wording stays scoped to decks')
    assert.match(html.description!, /canvas_get_selection.*canvas_commit_html/)
    assert.match(html.description!, /自动横向平铺.*真实的相对 artifact 路径/)
    assert.deepEqual(tools.filter(tool => tool.name !== 'canvas_create_html'), original.filter(tool => tool.name !== 'canvas_create_html'))
  }
  assert.deepEqual(canvasToolsForDesignType(undefined), original, 'general workspaces support the full PPT workflow')
  assert.deepEqual(canvasToolsForDesignType('slide_deck'), original, 'PPT tool definitions stay unchanged')
  assert.deepEqual(CANVAS_TOOLS, original, 'session scoping never mutates the shared definitions')
})

test('image HTML tools use ordinary layers without a special poster mode', () => {
  for (const name of ['canvas_create_html', 'canvas_commit_html']) {
    const tool = CANVAS_TOOLS.find(tool => tool.name === name)!
    assert.equal(Object.hasOwn(tool.inputSchema.properties!, 'poster_mode'), false)
  }
})

test('session tool definitions do not share nested schema objects', () => {
  const original = structuredClone(CANVAS_TOOLS)
  const prototype = canvasToolsForDesignType('prototype')
  const deck = canvasToolsForDesignType('slide_deck')
  prototype.find(tool => tool.name === 'canvas_create_html')!.inputSchema.properties!.width = { type: 'string' }
  deck.find(tool => tool.name === 'canvas_create_html')!.inputSchema.properties!.slide_index = { type: 'string' }
  prototype.find(tool => tool.name === 'canvas_get_selection')!.description = 'changed'
  assert.deepEqual(CANVAS_TOOLS, original)
  assert.deepEqual(canvasToolsForDesignType('slide_deck'), original)
  assert.deepEqual(canvasToolsForDesignType('prototype').find(tool => tool.name === 'canvas_create_html')!.inputSchema.properties!.width, { type: 'number', exclusiveMinimum: 0 })
})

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
    await canvas.apply('session', { type: 'node.resize', nodeId: html.node.id, width: 960, height: 540 })
    const resizedPreview = await canvas.previewTarget('session', html.node.id)
    assert.equal(resizedPreview.width, 960)
    assert.equal(resizedPreview.height, 540)
    assert.equal(resizedPreview.contentWidth, html.node.contentWidth)
    assert.equal(resizedPreview.contentHeight, html.node.contentHeight)
  }
  const posterSessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const poster = new DesignCanvasService(posterSessions, canvases)
  const html = await poster.createHtml('session', { title: 'poster text' })
  await assert.rejects(poster.previewTarget('session', html.node.id, ['missing']), (error: Error) => !error.message.includes('canvas_composite_not_allowed'))
})

test('an initial poster does not permanently force layers on later image or HTML work', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'poster-layer-gate-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Poster' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image', initialArtifactType: 'poster' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)

  const standalone = await canvas.createHtml('session', { title: 'New typography task', width: 1080, height: 1440 })
  writeFileSync(join(standalone.artifactPath, 'index.html'), '<!doctype html><h1>新的任务</h1>')
  const standaloneCommit = await canvas.commitHtml('session', standalone.node.id)
  assert.equal(standaloneCommit.document.nodes.length, 1)

  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', title: 'Poster background', width: 1080, height: 1440 })
  const text = await canvas.createHtml('session', { title: 'Poster text', width: 1080, height: 1440, passThrough: true })
  assert.equal(text.node.passThrough, true)
  writeFileSync(join(text.artifactPath, 'index.html'), '<!doctype html><style>html,body{background:transparent}</style><h1>真实文字</h1>')
  canvases.apply({ workspace, canvasId: 'test-canvas' }, { type: 'node.delete', nodeId: background.node.id })
  const textOnly = await canvas.commitHtml('session', text.node.id)
  assert.equal(textOnly.document.nodes.find(node => node.id === text.node.id)?.type, 'html', 'removing a background does not trap a later text task')
  await canvas.createImage('session', { sourcePath: 'background.svg', title: 'Replacement background', width: 1080, height: 1440 })
  const committed = await canvas.commitHtml('session', text.node.id)
  assert.equal(committed.document.nodes.find(node => node.id === text.node.id)?.type, 'html')
})

test('a precreated image container retains editable layers after reopening without an initial-type gate', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'poster-reuse-layered-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const location = { workspace, canvasId: 'test-canvas' }
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: location.canvasId, title: 'Layered poster' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: location.canvasId, designType: 'image', initialArtifactType: 'poster' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const created = await canvas.createHtml('session', { userInitiated: true, empty: true, content: '<!-- monkeyai-empty-container -->', x: 120, y: 240, width: 1080, height: 1440 })
  writeFileSync(join(created.artifactPath, 'index.html'), '<!doctype html><style>html,body{background:transparent}h1{transform:rotate(-8deg)}</style><h1>向上生长</h1>')
  const initialCommit = await canvas.commitHtml('session', created.node.id)
  assert.equal(initialCommit.document.nodes.length, 1)
  await canvas.apply('session', { type: 'node.update', nodeId: created.node.id, patch: { type: 'html', passThrough: true } })
  const reopened = new DesignCanvasService(sessions, new CanvasStore())
  const restoredText = await reopened.commitHtml('session', created.node.id)
  assert.equal(restoredText.document.nodes.length, 1)
  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await reopened.createImage('session', { sourcePath: 'background.svg', x: 120, y: 240, width: 1080, height: 1440 })
  await reopened.apply('session', { type: 'node.update', nodeId: created.node.id, patch: { type: 'html', zIndex: background.node.zIndex + 1 } })
  const committed = await reopened.commitHtml('session', created.node.id)
  assert.equal(committed.document.nodes.length, 2)
  const text = committed.document.nodes.find(node => node.id === created.node.id) as HtmlCanvasNode
  assert.equal(text.passThrough, true)
  assert.equal(text.empty, undefined)
  assert.ok(text.zIndex > background.node.zIndex)
  const target = await reopened.previewTarget('session', text.id, [background.node.id])
  assert.deepEqual(target.layers?.map(layer => layer.nodeId), [background.node.id, text.id])
})

test('image underlays reuse transparent-layer placement without changing locked source nodes', async t => {
  for (const mode of ['transparent', 'opaque', 'locked'] as const) await t.test(mode, async t => {
    const workspace = mkdtempSync(join(tmpdir(), 'image-text-layer-'))
    t.after(() => rmSync(workspace, { recursive: true, force: true }))
    const canvases = new CanvasStore()
    canvases.create(workspace, { id: 'canvas', title: 'Banner' })
    const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'image', initialArtifactType: 'image' } }) } as unknown as DesignSessions
    const canvas = new DesignCanvasService(sessions, canvases)
    const text = await canvas.createHtml('session', { width: 600, height: 200, passThrough: mode !== 'opaque' })
    writeFileSync(join(text.artifactPath, 'index.html'), '<!doctype html><h1>Banner</h1>')
    await canvas.commitHtml('session', text.node.id)
    if (mode === 'locked') await canvas.apply('session', { type: 'node.update', nodeId: text.node.id, patch: { type: 'html', locked: true } })
    writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#123456"/></svg>')
    const image = await canvas.createImage('session', { sourcePath: 'background.svg', width: 600, height: 200, x: text.node.x, y: text.node.y })
    assert.equal(image.node.x === text.node.x && image.node.y === text.node.y, mode !== 'opaque')
    const preserved = image.document.nodes.find(node => node.id === text.node.id)!
    assert.deepEqual([preserved.x, preserved.y, preserved.width, preserved.height], [text.node.x, text.node.y, text.node.width, text.node.height])
    if (mode === 'locked') assert.equal(preserved.locked, true)
    assert.equal(image.document.nodes.length, 2)
  })
})

test('brand assets retain individual composition geometry with or without a text layer', async t => {
  for (const withText of [false, true]) await t.test(withText ? 'with text' : 'images only', async t => {
    const workspace = mkdtempSync(join(tmpdir(), 'brand-composite-'))
    t.after(() => rmSync(workspace, { recursive: true, force: true }))
    const canvases = new CanvasStore()
    canvases.create(workspace, { id: 'canvas', title: 'Banner' })
    const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'image' } }) } as unknown as DesignSessions
    const canvas = new DesignCanvasService(sessions, canvases)
    const sources = [
      { name: 'background', x: 100, y: 200, width: 1000, height: 400, zIndex: 1 },
      { name: 'product', x: 600, y: 260, width: 260, height: 200, zIndex: 2 },
      { name: 'mascot', x: 800, y: 240, width: 160, height: 280, zIndex: 3 },
      { name: 'logo', x: 130, y: 220, width: 100, height: 60, zIndex: 4 },
    ]
    const images = []
    for (const source of sources) {
      const content = '<svg xmlns="http://www.w3.org/2000/svg" width="' + source.width + '" height="' + source.height + '"><rect width="' + source.width + '" height="' + source.height + '" fill="#123456"/></svg>'
      writeFileSync(join(workspace, source.name + '.svg'), content)
      const created = await canvas.createImage('session', { sourcePath: source.name + '.svg', title: source.name, width: source.width, height: source.height })
      await canvas.apply('session', { type: 'node.update', nodeId: created.node.id, patch: { type: 'image', x: source.x, y: source.y, zIndex: source.zIndex } })
      images.push({ node: created.node, content })
    }
    const text = withText ? await canvas.createHtml('session', { title: 'Banner text', width: 1000, height: 400, passThrough: true }) : undefined
    if (text) {
      writeFileSync(join(text.artifactPath, 'index.html'), '<!doctype html><style>html,body{background:transparent}</style><h1>品牌内容</h1>')
      await canvas.apply('session', { type: 'node.update', nodeId: text.node.id, patch: { type: 'html', x: 100, y: 200, zIndex: 5 } })
      await canvas.commitHtml('session', text.node.id)
    }
    const ids = [...images.map(image => image.node.id), ...(text ? [text.node.id] : [])]
    const main = text?.node.id ?? images[0]!.node.id
    const preview = await canvas.previewTarget('session', main, ids.filter(id => id !== main))
    assert.equal(preview.compositeMode, 'current')
    assert.deepEqual([preview.width, preview.height], [1000, 400])
    assert.deepEqual(preview.layers?.map(layer => layer.nodeId), ids)
    assert.deepEqual(preview.layers?.slice(0, 4).map(layer => [layer.x, layer.y, layer.width, layer.height]), sources.map(source => [source.x - 100, source.y - 200, source.width, source.height]))
    if (text) assert.deepEqual(preview.layers?.at(-1) && [preview.layers.at(-1)!.x, preview.layers.at(-1)!.y, preview.layers.at(-1)!.width, preview.layers.at(-1)!.height], [0, 0, 1000, 400])
    for (const image of images) {
      assert.equal(readFileSync(join(workspace, image.node.title + '.svg'), 'utf8'), image.content)
      assert.equal(readFileSync(join(workspace, '.monkeyai/design/canvas', image.node.source), 'utf8'), image.content)
    }
    const document = canvases.get({ workspace, canvasId: 'canvas' })
    assert.equal(document.nodes.length, withText ? 5 : 4)
    assert.equal(document.nodes.filter(node => node.type === 'html').length, withText ? 1 : 0)
  })
})

test('a visually blank composite preview is rejected before creating an output node', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'blank-composite-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Poster' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#123456"/></svg>')
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', title: 'Background', width: 20, height: 20 })
  const text = await canvas.createHtml('session', { title: 'Text', width: 20, height: 20, passThrough: true })
  const blank = await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ffffff' } }).png().toBuffer()

  await assert.rejects(
    canvas.savePreview('session', text.node.id, `data:image/png;base64,${blank.toString('base64')}`, { width: 20, height: 20, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align' }),
    (error: { data?: { reason?: string } }) => error.data?.reason === 'canvas_preview_blank',
  )
  assert.equal(canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.some(node => node.title === '合成海报'), false)

  const failed = await canvas.saveCompositeFailure('session', { width: 20, height: 20, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align', message: '合成结果为空白，请重新合成' })
  assert.equal(failed.compositeNode.title, '合成失败')
  assert.equal(failed.compositeNode.compositeError, '合成结果为空白，请重新合成')
  const visible = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="20" height="20"><rect width="10" height="20" fill="#000000"/></svg>') }]).removeAlpha().png().toBuffer()
  assert.equal((await sharp(visible).metadata()).hasAlpha, false)
  const recovered = await canvas.savePreview('session', text.node.id, `data:image/png;base64,${visible.toString('base64')}`, { width: 20, height: 20, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align' })
  assert.equal(recovered.compositeNode?.id, failed.compositeNode.id)
  assert.equal(recovered.compositeNode?.title, '合成海报')
  assert.equal(recovered.compositeNode?.compositeError, undefined)
  const location = { workspace, canvasId: 'test-canvas' }
  const customTitle = 'Affiche 京都 — ملصق'
  canvases.apply(location, { type: 'node.update', nodeId: failed.compositeNode.id, patch: { type: 'image', title: customTitle } })
  const retry = { width: 20, height: 20, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align' as const }
  const failedAgain = await canvas.saveCompositeFailure('session', { ...retry, message: 'render_timeout' })
  assert.equal(failedAgain.compositeNode.title, customTitle)
  const restored = await canvas.savePreview('session', text.node.id, `data:image/png;base64,${visible.toString('base64')}`, retry)
  assert.equal(restored.compositeNode?.title, customTitle)
  assert.equal(restored.compositeNode?.id, failed.compositeNode.id)
  assert.equal(new CanvasStore().get(location).nodes.find(node => node.id === failed.compositeNode.id)?.title, customTitle)
})

test('composite previews are thumbnails while canvas assets and outputs preserve full resolution', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'composite-thumbnail-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Poster' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', width: 1080, height: 1440 })
  const text = await canvas.createHtml('session', { width: 1080, height: 1440, passThrough: true })
  const composite = { width: 1080, height: 1440, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align' as const }
  let compositeNodeId: string | undefined
  for (const format of ['png', 'jpeg'] as const) {
    const image = sharp({ create: { width: 2160, height: 2880, channels: 4, background: '#00000000' } }).composite([{ input: Buffer.from('<svg width="2160" height="2880"><rect width="1080" height="2880" fill="#123456"/></svg>') }])
    const data = await (format === 'png' ? image.png() : image.jpeg()).toBuffer()
    const dataUrl = `data:image/${format};base64,${data.toString('base64')}`
    const saved = await canvas.savePreview('session', text.node.id, dataUrl, composite)
    assert.ok(saved.compositeNode)
    if (compositeNodeId) assert.equal(saved.compositeNode.id, compositeNodeId, 'recomposition reuses the same node')
    compositeNodeId = saved.compositeNode.id
    assert.equal(saved.compositeNode.width, 1080)
    assert.equal(saved.compositeNode.height, 1440)
    const preview = readFileSync(saved.previewPath)
    const metadata = await sharp(preview).metadata()
    assert.equal(metadata.format, format)
    assert.equal(metadata.width, 768)
    assert.equal(metadata.height, 1024)
    assert.ok(preview.length < data.length)
    if (format === 'png') {
      assert.equal(metadata.hasAlpha, true)
      assert.equal((await sharp(preview).stats()).channels.at(-1)?.min, 0, 'transparent areas remain transparent')
    }
    const extension = format === 'jpeg' ? 'jpg' : 'png'
    assert.ok(saved.compositeNode.source.endsWith(`.${extension}`))
    assert.ok(saved.outputPath?.endsWith(`.${extension}`))
    const assetPath = join(workspace, '.monkeyai/design/test-canvas', saved.compositeNode.source)
    assert.deepEqual(readFileSync(assetPath), data, 'canvas asset keeps the original bytes')
    assert.ok(saved.outputPath)
    assert.deepEqual(readFileSync(saved.outputPath), data, 'export keeps the original bytes')
    const previewNode = saved.document.nodes.find(node => node.id === text.node.id)
    assert.ok(previewNode?.type === 'html')
    assert.equal(previewNode.preview, `previews/${saved.compositeNode.id}.${format === 'png' ? 'png' : 'jpg'}`)
    assert.equal(saved.compositeNode.preview, previewNode.preview)
    assert.ok(preview.length <= 2 * 1024 * 1024)
    const standalone = await canvas.savePreview('session', text.node.id, dataUrl)
    assert.deepEqual(readFileSync(standalone.previewPath), data, 'standalone screenshots are not downscaled')
    assert.deepEqual(readFileSync(saved.previewPath), preview, 'standalone captures cannot overwrite a composite thumbnail')
  }
  const small = await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="20" height="20"><rect width="10" height="20" fill="#000000"/></svg>') }]).png().toBuffer()
  const saved = await canvas.savePreview('session', text.node.id, `data:image/png;base64,${small.toString('base64')}`, composite)
  assert.deepEqual(readFileSync(saved.previewPath), small, 'small previews are neither enlarged nor re-encoded')
})

test('imported photos, catalog references and video frames keep their encoded format', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-import-format-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Images' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  let preview: Response
  const canvas = new DesignCanvasService(sessions, canvases, undefined, async () => preview)
  const video = (await canvas.createBlankVideo('session', { x: 0, y: 0, width: 120, height: 80 })).node
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    const data = await sharp({ create: { width: 120, height: 80, channels: 4, background: { r: 120, g: 60, b: 30, alpha: format === 'png' ? 0.5 : 1 } } }).toFormat(format).toBuffer()
    const extension = format === 'jpeg' ? 'jpg' : format
    const dataUrl = `data:image/${format};base64,${data.toString('base64')}`
    const imported = await canvas.importImage('session', { name: `photo.${extension}`, dataUrl, x: 10, y: 20 })
    assert.ok(imported.node.source.endsWith(`.${extension}`))
    assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/test-canvas', imported.node.source)), data, 'original image is not re-encoded')
    assert.deepEqual([imported.node.width, imported.node.height], [120, 80])
    const appended = await canvas.appendVideoImage('session', { nodeId: video.id, name: `photo.${extension}`, dataUrl })
    const clip = appended.node.clips!.at(-1)!
    assert.ok(clip.source.endsWith(`.${extension}`))
    assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/test-canvas', clip.source)), data)
    preview = new Response(data, { headers: { 'content-type': `image/${format}` } })
    const reference = await canvas.saveCatalogPreview('session', 'https://storage.baizhi.cloud/preview')
    assert.ok(reference.endsWith(`.${extension}`))
    assert.deepEqual(readFileSync(join(workspace, reference)), data)
  }
})

test('EXIF rotation keeps JPEG encoding and uses the rotated dimensions', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-import-orientation-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Rotated photo' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const data = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#123456' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const imported = await canvas.importImage('session', { name: 'rotated.jpg', dataUrl: `data:image/jpeg;base64,${data.toString('base64')}`, x: 0, y: 0 })
  assert.ok(imported.node.source.endsWith('.jpg'))
  assert.deepEqual([imported.node.width, imported.node.height], [80, 120])
  const metadata = await sharp(readFileSync(join(workspace, '.monkeyai/design/test-canvas', imported.node.source))).metadata()
  assert.equal(metadata.format, 'jpeg')
  assert.equal(metadata.orientation, undefined)
  assert.deepEqual([metadata.width, metadata.height], [80, 120])
})

test('composite thumbnails enforce a byte budget and remain independent across layouts', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'composite-budget-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  const location = { workspace, canvasId: 'test-canvas' }
  canvases.create(workspace, { id: 'test-canvas', title: 'Poster' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', width: 1080, height: 1440 })
  const text = await canvas.createHtml('session', { width: 1080, height: 1440, passThrough: true })
  const composite = { width: 1080, height: 1440, sourceNodeIds: [background.node.id, text.node.id], compositeMode: 'align' as const }
  const noise = randomFillSync(Buffer.alloc(1024 * 1024 * 4))
  const original = await sharp(noise, { raw: { width: 1024, height: 1024, channels: 4 } }).png().toBuffer()
  assert.ok(original.length > 2 * 1024 * 1024)
  const aligned = await canvas.savePreview('session', text.node.id, `data:image/png;base64,${original.toString('base64')}`, composite)
  const thumbnail = readFileSync(aligned.previewPath)
  const metadata = await sharp(thumbnail).metadata()
  assert.ok(thumbnail.length <= 2 * 1024 * 1024)
  assert.ok(metadata.width! < 1024, 'a 1024px image may still need shrinking to fit the byte budget')
  assert.equal(metadata.hasAlpha, true)

  const large = await sharp(randomFillSync(Buffer.alloc(2160 * 2160 * 3)), { raw: { width: 2160, height: 2160, channels: 3 } }).png().toBuffer()
  assert.ok(large.length > 12 * 1024 * 1024 && large.length < 20 * 1024 * 1024)
  const current = await canvas.savePreview('session', text.node.id, `data:image/png;base64,${large.toString('base64')}`, { ...composite, compositeMode: 'current' })
  assert.notEqual(current.previewPath, aligned.previewPath)
  assert.deepEqual(readFileSync(aligned.previewPath), thumbnail, 'another layout cannot overwrite an earlier thumbnail')
  assert.deepEqual(readFileSync(current.outputPath!), large, 'an original over the preview limit still exports unchanged')
  assert.ok(readFileSync(current.previewPath).length <= 2 * 1024 * 1024)
  assert.ok(current.compositeNode?.preview)

  const nodesBefore = canvases.get(location).nodes
  const oversized = Buffer.alloc(20 * 1024 * 1024 + 1)
  original.copy(oversized)
  await assert.rejects(canvas.savePreview('session', text.node.id, `data:image/png;base64,${oversized.toString('base64')}`, composite), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_preview')
  assert.deepEqual(canvases.get(location).nodes, nodesBefore, 'an oversized result must not be committed')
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
  const empty = await canvas.createHtml('session', { title: 'Legacy user container', userInitiated: true, content: '<!doctype html><!-- monkeyai-empty-container -->' })
  await canvas.setSelection('session', { nodeIds: [empty.node.id], focusedNodeId: empty.node.id })
  const selected = await canvas.getSelection('session')
  assert.equal(selected.nodes[0]?.type === 'html' ? selected.nodes[0].empty : undefined, true, 'legacy marker is migrated before the agent can overwrite it')
  writeFileSync(join(empty.artifactPath, 'index.html'), '<!doctype html><h1>Must wait for style</h1>')
  await assert.rejects(canvas.commitHtml('session', empty.node.id), (error: { data?: { reason?: string } }) => error.data?.reason === 'prototype_style_choice_required')
  assert.equal(canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.find(node => node.id === empty.node.id)?.type === 'html'
    ? (canvases.get({ workspace, canvasId: 'test-canvas' }).nodes.find(node => node.id === empty.node.id) as { empty?: boolean }).empty
    : undefined, true)
  design.styleDecision = 'skipped'
  const committed = await canvas.commitHtml('session', empty.node.id)
  assert.equal(committed.document.nodes.find(node => node.id === empty.node.id)?.type === 'html'
    ? (committed.document.nodes.find(node => node.id === empty.node.id) as { empty?: boolean }).empty
    : undefined, undefined)
  const html = await canvas.createHtml('session', { title: 'Allowed after skip' })
  assert.equal(html.node.type, 'html')
})

test('general design HTML artifacts persist their pending state until a successful commit', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-html-pending-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Logo' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const page = await canvas.createHtml('session', { title: 'Logo 概念板' })
  assert.equal(page.node.draft, true, '未写 HTML 的概念板属于待提交产物，而不是缺失文件')
  const location = { workspace, canvasId: 'test-canvas' }
  const reopened = new CanvasStore()
  const storedNode = () => reopened.get(location).nodes.find(node => node.id === page.node.id) as HtmlCanvasNode
  assert.equal(storedNode().draft, true, '重开画布仍能识别待生成产物')
  await assert.rejects(canvas.commitHtml('session', page.node.id), (error: { data?: { reason?: string } }) => error.data?.reason === 'canvas_html_entry_missing')
  assert.equal(storedNode().draft, true, '提交失败不能提前标记为已完成')
  writeFileSync(join(page.artifactPath, 'index.html'), '<main>Logo concepts</main>')
  assert.equal(storedNode().draft, true, '仅写入文件不代表整个产物已经提交')
  await canvas.commitHtml('session', page.node.id)
  assert.equal(storedNode().draft, false)
  const empty = await canvas.createHtml('session', { title: '用户空容器', userInitiated: true, empty: true, draft: false, content: '<!-- monkeyai-empty-container -->' })
  assert.equal(empty.node.draft, false, '用户预建空容器不冒充 Agent 生成任务')
  const ready = await canvas.createHtml('session', { title: '已有内容', content: '<main>Ready</main>' })
  assert.equal(ready.node.draft, undefined, '直接带内容创建的产物保持可见')
})

test('general workspace HTML creation honors an explicit slide index', async t => {
  for (const designType of ['prototype', 'image', 'video', undefined] as const) {
    await t.test(designType ?? 'general design', async t => {
      const workspace = mkdtempSync(join(tmpdir(), 'canvas-html-slide-index-'))
      t.after(() => rmSync(workspace, { recursive: true, force: true }))
      const canvases = new CanvasStore()
      canvases.create(workspace, { id: 'test-canvas', title: 'HTML' })
      const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType, styleDecision: 'selected' } }) } as unknown as DesignSessions
      const service = new DesignCanvasService(sessions, canvases)
      const notifications: unknown[] = []
      const tools = new CanvasTools({ service, session: () => 'session', changed: (...args) => notifications.push(args), capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
      const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
      // 显式页码是“这是一页幻灯片”的唯一信号，所有会话类型都按同一规则排页。
      for (const [index, title] of ['Console', 'Settings'].entries()) {
        const created = await call('canvas_create_html', { title, slide_index: index + 1 })
        assert.equal(created.isError, undefined, JSON.stringify(created))
        const { node, artifact_path: artifactPath } = created.structuredContent as { node: HtmlCanvasNode; artifact_path: string }
        assert.equal(node.type, 'html')
        assert.equal(node.slideIndex, index + 1)
        assert.equal(node.draft, true)
        assert.deepEqual([node.width, node.height], [1920, 1080])
        const content = `<!doctype html><main><h1>${title}</h1><button>Run</button></main>`
        writeFileSync(join(artifactPath, 'index.html'), content)
        const committed = await call('canvas_commit_html', { node_id: node.id })
        assert.equal(committed.isError, undefined, JSON.stringify(committed))
        assert.equal(readFileSync(join(artifactPath, 'index.html'), 'utf8'), content)
      }
      const nodes = (await service.get('session')).document.nodes
      assert.equal(nodes.length, 2)
      assert.equal(notifications.length, 4)
      // 显式页序就是排页依据：所有会话类型都按页码横向展开，不能叠在一起。
      assert.deepEqual(nodes.map(node => [node.x, node.y]), [[0, 0], [1920 + 48, 0]])
      const invalid = await call('canvas_create_html', { slide_index: 0 })
      assert.equal(invalid.isError, true)
      assert.equal((await service.get('session')).document.nodes.length, 2)
    })
  }
})

test('HTML commit reports an actionable size limit to the agent before marking a slide ready', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-html-limit-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'HTML' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'slide_deck', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, canvases)
  const tools = new CanvasTools({ service, session: () => 'session', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const page = await service.createHtml('session', { slideIndex: 1 })
  const entry = join(page.artifactPath, 'index.html')
  writeFileSync(entry, 'x'.repeat(MAX_HTML_ARTIFACT_BYTES + 1))
  const result = await tools.handle('canvas_commit_html', { node_id: page.node.id }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result.content), new RegExp(`canvas_html_too_large.*${MAX_HTML_ARTIFACT_BYTES}.*canvas_add_artifact_asset`))
  assert.equal((canvases.get({ workspace, canvasId: 'test-canvas' }).nodes[0] as HtmlCanvasNode).draft, true)
  await assert.rejects(service.updateHtml('session', page.node.id, '中'.repeat(Math.ceil(MAX_HTML_ARTIFACT_BYTES / 3))), (error: { data?: { reason?: string } }) => error.data?.reason === 'canvas_html_too_large')
  writeFileSync(entry, '<main>fixed</main>')
  const committed = await service.commitHtml('session', page.node.id)
  assert.equal((committed.document.nodes[0] as HtmlCanvasNode).draft, false)
  for (const name of ['canvas_create_html', 'canvas_commit_html']) assert.match(CANVAS_TOOLS.find(tool => tool.name === name)!.description!, new RegExp(`${MAX_HTML_ARTIFACT_BYTES}`))
})

test('duplicate copies mixed containers and gives HTML an independent artifact', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-duplicate-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Duplicate' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'prototype', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const originalContent = '<!doctype html><h1>Original</h1>'
  const page = await canvas.createHtml('session', { title: '首页', x: 10, y: 20, content: originalContent })
  writeFileSync(join(workspace, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>')
  const image = await canvas.createImage('session', { sourcePath: 'image.svg', title: '配图', x: 50, y: 60, width: 100, height: 100 })

  const result = await canvas.duplicate('session', [page.node.id, image.node.id])
  assert.equal(result.nodes.length, 2)
  const copiedPage = result.nodes[0]!
  const copiedImage = result.nodes[1]!
  assert.equal(copiedPage.type, 'html')
  assert.equal(copiedPage.title, '首页 副本')
  assert.equal(copiedPage.x, page.node.x + 24)
  assert.equal(copiedPage.type === 'html' ? copiedPage.entry : '', `artifacts/${copiedPage.id}/index.html`)
  assert.equal(readFileSync(join(workspace, '.monkeyai/design/test-canvas/artifacts', copiedPage.id, 'index.html'), 'utf8'), originalContent)
  assert.equal(copiedImage.type, 'image')
  assert.equal(copiedImage.x, image.node.x + 24)

  await canvas.updateHtml('session', copiedPage.id, '<!doctype html><h1>Copy</h1>')
  assert.equal(readFileSync(join(page.artifactPath, 'index.html'), 'utf8'), originalContent)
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

test('an existing deck edit can inherit its learned style without opening the style picker', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'slide-inherited-style-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Deck patches' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'slide_deck' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)

  writeFileSync(join(workspace, 'DESIGN.md'), '# Inherited source deck style')
  await assert.rejects(canvas.createHtml('session', { title: 'Patch', slideIndex: 1, styleSource: 'inherited' }), (error: { data?: { reason?: string } }) => error.data?.reason === 'slide_style_choice_required')
  writeFileSync(join(workspace, 'EDIT_PLAN.json'), '{"mode":"strict","operations":[{"type":"replace","source_slide_index":7,"generated_slide_index":1}]}')
  const html = await canvas.createHtml('session', { title: 'Replace source slide 7', slideIndex: 1, styleSource: 'inherited' })
  assert.equal(html.node.slideIndex, 1)
  assert.equal((await canvas.styleChoice('session')).inheritedStyle, true)
  const empty = await canvas.createHtml('session', { title: 'Prepared patch container', userInitiated: true, empty: true, slideIndex: 2, content: '<!doctype html><!-- monkeyai-empty-container -->' })
  writeFileSync(join(empty.artifactPath, 'index.html'), '<h1>Inherited patch</h1>')
  const committed = await canvas.commitHtml('session', empty.node.id)
  assert.equal(committed.document.nodes.find(node => node.id === empty.node.id)?.type === 'html'
    ? (committed.document.nodes.find(node => node.id === empty.node.id) as { empty?: boolean }).empty
    : undefined, undefined)
})

test('a general workspace deck exports once its pages declare indexes', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-general-deck-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'General deck' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  await assert.rejects(canvas.preparePptx('session'), (error: { data?: { reason?: string } }) => error.data?.reason === 'not_a_slide_deck')
  const cover = await canvas.createHtml('session', { title: 'Cover', slideIndex: 1, x: 700, y: 500 })
  const agenda = await canvas.createHtml('session', { title: 'Agenda', slideIndex: 2, x: 700, y: 500 })
  // 模型给的坐标不能把两页叠在一起，页码才是排页依据。
  assert.deepEqual([cover.node.x, cover.node.y, agenda.node.x, agenda.node.y], [0, 0, 1920 + 48, 0])
  for (const page of [cover, agenda]) writeFileSync(join(page.artifactPath, 'index.html'), `<h1>${page.node.title}</h1>`)
  await canvas.commitHtml('session', cover.node.id)
  await canvas.commitHtml('session', agenda.node.id)
  const prepared = await canvas.preparePptx('session')
  assert.equal(prepared.slideCount, 2)
  const manifest = JSON.parse(readFileSync(prepared.manifestPath, 'utf8')) as { slides: Array<{ slide_index: number; artifact_path: string }> }
  assert.deepEqual(manifest.slides.map(slide => slide.slide_index), [1, 2])
})

test('unindexed general workspace pages are not treated as a deck', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-general-web-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'General web' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', styleDecision: 'selected' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const page = await canvas.createHtml('session', { title: 'Landing', x: 260, y: 180 })
  assert.equal(page.node.slideIndex, undefined)
  assert.deepEqual([page.node.width, page.node.height], [1440, 900])
  assert.deepEqual([page.node.x, page.node.y], [260, 180])
  writeFileSync(join(page.artifactPath, 'index.html'), '<h1>Landing</h1>')
  await canvas.commitHtml('session', page.node.id)
  await assert.rejects(canvas.preparePptx('session'), (error: { data?: { reason?: string } }) => error.data?.reason === 'not_a_slide_deck')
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

test('new image containers use proportional defaults and anchored results retain the display long edge', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-image-size-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Images' })
  const canvas = new DesignCanvasService(sessions, canvases)
  for (const [name, width, height, expectedWidth, expectedHeight] of [
    ['square', 2048, 2048, 1350, 1350],
    ['landscape', 2400, 1200, 1800, 900],
    ['portrait', 1200, 2400, 675, 1350],
    ['small', 120, 80, 120, 80],
  ] as const) {
    writeFileSync(join(workspace, `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="red"/></svg>`)
    const { node } = await canvas.createImage('session', { sourcePath: `${name}.svg` })
    assert.deepEqual([node.width, node.height], [expectedWidth, expectedHeight])
  }
  const explicit = await canvas.createImage('session', { sourcePath: 'square.svg', width: 360, height: 240 })
  assert.deepEqual([explicit.node.width, explicit.node.height], [360, 240])
  const anchored = await canvas.createImage('session', { sourcePath: 'landscape.svg', replaceNodeId: explicit.node.id, placeBeside: true })
  assert.deepEqual([anchored.node.width, anchored.node.height], [360, 180], '原图保留手动尺寸，生成副本沿用长边并按实际比例展示')
})

test('new containers inherit manual long edges while filled media follows actual aspect ratios', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-preferred-size-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Preferred sizes' })
  const canvas = new DesignCanvasService(sessions, canvases)
  for (const [name, width, height] of [['landscape', 1600, 900], ['portrait', 900, 1600], ['small', 16, 9]] as const) {
    writeFileSync(join(workspace, `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)
  }
  writeFileSync(join(workspace, 'video.mp4'), Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisomvideo')]))
  const image = (await canvas.createImage('session', { sourcePath: 'landscape.svg' })).node
  await canvas.apply('session', { type: 'node.resize', nodeId: image.id, width: 720, height: 480, userInitiated: true })
  for (const [sourcePath, expected] of [['landscape.svg', [720, 405]], ['portrait.svg', [405, 720]], ['small.svg', [720, 405]]] as const) {
    const result = await canvas.createImage('session', { sourcePath })
    assert.deepEqual([result.node.width, result.node.height], [...expected])
  }
  const blankImage = (await canvas.createBlankImage('session', { x: 0, y: 0 })).node
  assert.deepEqual([blankImage.width, blankImage.height], [720, 720])
  const explicit = (await canvas.createImage('session', { sourcePath: 'portrait.svg', width: 300, height: 200 })).node
  assert.deepEqual([explicit.width, explicit.height], [300, 200], '显式展示尺寸优先')
  const anchored = (await canvas.createImage('session', { sourcePath: 'portrait.svg', replaceNodeId: image.id, placeBeside: true })).node
  assert.deepEqual([anchored.width, anchored.height], [405, 720], '以已有容器为参照时沿用长边，不把竖图裁成旧横向容器')
  const blankVideo = (await canvas.createBlankVideo('session', { x: 0, y: 0 })).node
  assert.deepEqual([blankVideo.width, blankVideo.height], [400, 400], '图片偏好不影响视频')
  await canvas.apply('session', { type: 'node.resize', nodeId: blankVideo.id, width: 450, height: 800, userInitiated: true })
  const video = (await canvas.createVideo('session', { sourcePath: 'video.mp4', durationMs: 6000, width: 1920, height: 1080 })).node
  assert.deepEqual([video.width, video.height], [800, 450], '成片分辨率只提供比例，不覆盖展示长边')
  const squareVideo = (await canvas.createVideo('session', { sourcePath: 'video.mp4', durationMs: 6000, width: 1920, height: 1080, parameters: { aspectRatio: '1:1' } })).node
  assert.deepEqual([squareVideo.width, squareVideo.height], [800, 450], '实际成片像素优先，不能按请求字段把横片裁成方片')
  const newBlankVideo = (await canvas.createBlankVideo('session', { x: 0, y: 0 })).node
  assert.deepEqual([newBlankVideo.width, newBlankVideo.height], [800, 800])
  const filledVideo = (await canvas.createVideo('session', { sourcePath: 'video.mp4', replaceNodeId: blankVideo.id, durationMs: 6000, parameters: { aspectRatio: 'adaptive' } })).node
  assert.deepEqual([filledVideo.width, filledVideo.height], [450, 800], '填充既有视频保留原尺寸')
  await canvas.apply('session', { type: 'node.resize', nodeId: image.id, width: 1000, height: 800 })
  const reopened = new DesignCanvasService(sessions, new CanvasStore())
  assert.equal((await reopened.createImage('session', { sourcePath: 'landscape.svg' })).node.width, 720, '自动调整及重新打开不改变手动偏好')
  const text = (await canvas.createText('session', { x: 0, y: 0 })).node
  const html = (await canvas.createHtml('session', {})).node
  const project = (await canvas.createMediaProject('session', { x: 0, y: 0, projectKind: 'video' })).node
  await canvas.apply('session', { type: 'node.batch', operations: [
    { type: 'node.resize', nodeId: text.id, width: 560, height: 400, userInitiated: true },
    { type: 'node.resize', nodeId: html.id, width: 720, height: 600, userInitiated: true },
    { type: 'node.resize', nodeId: project.id, width: 960, height: 720, userInitiated: true },
  ] })
  const newText = (await canvas.createText('session', { x: 0, y: 0 })).node
  const newHtml = (await canvas.createHtml('session', {})).node
  const newProject = (await canvas.createMediaProject('session', { x: 0, y: 0, projectKind: 'video' })).node
  assert.deepEqual([newText.width, newText.height], [560, 360])
  assert.deepEqual([newHtml.width, newHtml.height], [720, 450])
  assert.deepEqual([newHtml.contentWidth, newHtml.contentHeight], [1440, 900], 'HTML 展示尺寸不能改变内容分辨率')
  assert.deepEqual([newProject.width, newProject.height], [960, 600])
})

test('image anchors fill empty containers and place occupied-container results beside the source', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-image-container-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Images' })
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'first.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>')
  writeFileSync(join(workspace, 'second.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="blue"/></svg>')

  const blank = (await canvas.createBlankImage('session', { x: 10, y: 20 })).node
  assert.equal(blank.empty, true)
  assert.deepEqual([blank.width, blank.height], [400, 400])
  const filled = await canvas.createImage('session', { sourcePath: 'first.svg', replaceNodeId: blank.id, title: 'First' })
  assert.equal(filled.node.id, blank.id)
  assert.equal(filled.node.empty, undefined)
  assert.equal(filled.document.nodes.length, 1)
  assert.deepEqual({ x: filled.node.x, y: filled.node.y, width: filled.node.width, height: filled.node.height }, { x: 10, y: 20, width: 400, height: 400 * 2 / 3 })

  const adjacent = await canvas.createImage('session', { sourcePath: 'second.svg', replaceNodeId: filled.node.id, placeBeside: true, title: 'Second' })
  assert.notEqual(adjacent.node.id, filled.node.id)
  assert.equal(adjacent.document.nodes.length, 2)
  assert.ok(adjacent.document.nodes.some(node => node.id === filled.node.id), 'occupied source container must remain')
  assert.deepEqual({ x: adjacent.node.x, y: adjacent.node.y, width: adjacent.node.width, height: adjacent.node.height }, { x: 442, y: 20, width: 400, height: 400 * 2 / 3 })
  assert.ok(adjacent.node.zIndex > filled.node.zIndex)
  assert.equal(adjacent.operation.type, 'node.create')

  const replaced = await canvas.createImage('session', { sourcePath: 'second.svg', replaceNodeId: adjacent.node.id, replaceOccupied: true, title: 'Processed' })
  assert.equal(replaced.node.id, adjacent.node.id)
  assert.equal(replaced.document.nodes.length, 2, 'processed output replaces the prepared copy in place')
  assert.deepEqual({ x: replaced.node.x, y: replaced.node.y, zIndex: replaced.node.zIndex }, { x: adjacent.node.x, y: adjacent.node.y, zIndex: adjacent.node.zIndex })
})

test('video anchors fill empty containers and retain prior generations as versions', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-video-container-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Videos' })
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'first.mp4'), Buffer.from('first-video'))
  writeFileSync(join(workspace, 'second.mp4'), Buffer.from('second-video'))

  const blank = (await canvas.createBlankVideo('session', { x: 10, y: 20 })).node
  assert.equal(blank.empty, true)
  assert.equal(blank.parameters?.aspectRatio, '1:1')
  assert.deepEqual([blank.width, blank.height], [400, 400])
  const filled = await canvas.createVideo('session', { sourcePath: 'first.mp4', replaceNodeId: blank.id, durationMs: 6000, parameters: { model: 'video-1', aspectRatio: '16:9', durationSeconds: 6 } })
  assert.equal(filled.node.id, blank.id)
  assert.equal(filled.node.empty, undefined)
  assert.equal(filled.node.versions?.length, 0, 'the active generation is not duplicated in version history')
  assert.deepEqual({ x: filled.node.x, y: filled.node.y, width: filled.node.width, height: filled.node.height }, { x: -56, y: 70, width: 533, height: 300 })
  await assert.rejects(canvas.previewTarget('session', filled.node.id), (error: { data?: { reason?: string } }) => error.data?.reason === 'canvas_preview_unsupported')

  const subtitles = [{ id: 'subtitle-1', text: '原片字幕', x: .5, y: .85, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', startMs: 0 }]
  canvases.apply({ workspace, canvasId: 'test-canvas' }, { type: 'node.update', nodeId: filled.node.id, patch: { type: 'video', subtitles } })
  const regenerated = await canvas.createVideo('session', { sourcePath: 'second.mp4', replaceNodeId: filled.node.id, durationMs: 8000, title: 'Second' })
  assert.equal(regenerated.node.id, filled.node.id)
  assert.equal(regenerated.document.nodes.length, 1)
  assert.equal(regenerated.node.versions?.length, 1)
  assert.equal(regenerated.node.versions?.[0]?.source, filled.node.source)
  assert.equal(regenerated.node.versions?.[0]?.action, 'generated')
  assert.deepEqual(regenerated.node.versions?.[0]?.subtitles, subtitles, '历史视频应保留自己的字幕')
  assert.equal(regenerated.node.subtitles, undefined, '新视频不能套用旧视频的字幕')
  assert.deepEqual(regenerated.node.parameters, { model: 'video-1', aspectRatio: '16:9', durationSeconds: 8 })
  assert.deepEqual({ x: regenerated.node.x, y: regenerated.node.y, width: regenerated.node.width, height: regenerated.node.height }, { x: -56, y: 70, width: 533, height: 300 })

  const widescreen = (await canvas.createBlankVideo('session', { x: 10, y: 20, width: 640, height: 360 })).node
  assert.equal(widescreen.parameters?.aspectRatio, '16:9')
  const squared = await canvas.createVideo('session', { sourcePath: 'second.mp4', replaceNodeId: widescreen.id, durationMs: 4000, width: 1280, height: 720, parameters: { aspectRatio: '1:1' } })
  assert.equal(squared.node.parameters?.aspectRatio, '1:1')
  assert.deepEqual({ x: squared.node.x, y: squared.node.y, width: squared.node.width, height: squared.node.height }, { x: widescreen.x, y: widescreen.y, width: 640, height: 360 }, '实际返回横片不能被请求中的1:1或旧占位框裁切')
  const kept = await canvas.createVideo('session', { sourcePath: 'second.mp4', replaceNodeId: squared.node.id, durationMs: 4000, width: 1024, height: 1024, parameters: { aspectRatio: '16:9' } })
  assert.deepEqual({ x: kept.node.x, y: kept.node.y, width: kept.node.width, height: kept.node.height }, { x: widescreen.x + 80, y: widescreen.y - 60, width: 480, height: 480 }, '实际返回方片按方片展示，不伪装为请求的16:9')
})

test('GIF imports preserve animated image bytes', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-gif-import-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'GIF' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const singleFrame = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  singleFrame.writeUInt16LE(1000, 6)
  singleFrame.writeUInt16LE(1000, 8)
  const frame = singleFrame.subarray(19, -1)
  const gif = Buffer.concat([singleFrame.subarray(0, -1), ...Array.from({ length: 20 }, () => frame), Buffer.from([0x3b])])

  const imported = await canvas.importImage('session', { name: 'animated.gif', dataUrl: `data:image/gif;base64,${gif.toString('base64')}`, x: 15, y: 25 })
  assert.equal(imported.node.source.endsWith('.gif'), true)
  assert.equal(imported.node.title, 'animated.gif')
  assert.deepEqual([imported.node.x, imported.node.y, imported.node.width, imported.node.height], [15, 25, 1000, 1000])
  assert.equal(readFileSync(join(workspace, '.monkeyai/design/test-canvas', imported.node.source)).equals(gif), true)
})

test('animated GIFs expand into a bounded adjacent timeline and preserve looping', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-gif-timeline-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'GIF timeline' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const width = 3, height = 2, pages = 250
  const frames = Array.from({ length: pages }, (_, page) => {
    const frame = Buffer.alloc(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel++) frame.set(page % 2 ? [240, 30, 40, 255] : [20, 80, 230, 255], pixel * 4)
    return frame
  })
  const gif = await sharp(Buffer.concat(frames), { raw: { width, height: height * pages, channels: 4, pageHeight: height } }).gif({ delay: Array(pages).fill(50), loop: 3 }).toBuffer()
  const original = await canvas.importImage('session', { name: 'animation.gif', dataUrl: `data:image/gif;base64,${gif.toString('base64')}`, x: 10, y: 20 })

  const info = await canvas.inspectGif('session', original.node.id)
  assert.deepEqual({ frameCount: info.frameCount, durationMs: info.durationMs, loopCount: info.loopCount }, { frameCount: pages, durationMs: pages * 50, loopCount: 3 })
  const expanded = await canvas.expandGifTimeline('session', { nodeId: original.node.id, startMs: 1_000 })
  assert.equal(expanded.sampled, true)
  assert.equal(expanded.durationMs, 10_000)
  assert.ok(expanded.frameCount <= 120)
  assert.equal(expanded.node.loopCount, 3)
  assert.equal(expanded.node.x, original.node.x + original.node.width + 40)
  assert.equal(expanded.document.nodes.some(node => node.id === original.node.id), true, '原 GIF 应保留')
  assert.ok(expanded.node.clips?.every(clip => clip.source.endsWith('.png')))

  const exported = await canvas.exportVideoGif('session', expanded.node.id)
  const metadata = await sharp(join(workspace, '.monkeyai/design/test-canvas', exported.source), { animated: true }).metadata()
  assert.equal(metadata.loop, 3)
  assert.ok((metadata.pages ?? 0) <= 120)
})

test('local MP4 imports become sized video nodes and reject spoofed media', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-video-import-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Videos' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.from('video')])

  const imported = await canvas.importVideo('session', { name: 'clip.mp4', dataUrl: `data:video/mp4;base64,${mp4.toString('base64')}`, x: 12, y: 24, width: 1920, height: 1080, durationMs: 6500 })
  assert.equal(imported.node.type, 'video')
  assert.equal(imported.node.title, 'clip.mp4')
  assert.equal(imported.node.empty, undefined)
  assert.equal(imported.node.durationMs, 6500)
  assert.deepEqual({ x: imported.node.x, y: imported.node.y, width: imported.node.width, height: imported.node.height }, { x: 12, y: 24, width: 800, height: 450 })
  assert.equal(imported.node.source?.endsWith('.mp4'), true)
  assert.equal(readFileSync(join(workspace, '.monkeyai/design/test-canvas', imported.node.source!)).equals(mp4), true)

  await assert.rejects(canvas.importVideo('session', { name: 'fake.mp4', dataUrl: `data:video/mp4;base64,${Buffer.from('not a video').toString('base64')}`, x: 0, y: 0, width: 640, height: 360, durationMs: 1000 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_video_import')
})

test('large MP4, WebM and WAV exports create canvas media without the external upload limit', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-large-export-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Large exports' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = await canvas.createMediaProject('session', { projectKind: 'video', x: 0, y: 0 })
  const { uiTools } = await import('../ui.ts')
  const { designCatalogSource } = await import('../catalog/catalog.ts')
  const { createFixtureResources } = await import('../../test/resource-fixtures.ts')
  let changes = 0
  const handle = uiTools({ catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub', canvas, sessions, media: {} as import('../media/media-service.ts').MediaService, request: async <T>() => ({} as T), notify(method) { if (method === DESIGN_CANVAS_CHANGED) changes++ }, mcpServers: async () => [], resolveStyleChoice() {} })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  const call = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    const response = await handle(tool, { sessionId: 'session', ...args }, context)
    assert.equal(response.isError, undefined, JSON.stringify(response.content))
    return (response.structuredContent as { result: T }).result
  }
  for (const format of ['mp4', 'webm', 'wav'] as const) {
    const bytes = Buffer.alloc(31 * 1024 * 1024)
    if (format === 'mp4') bytes.write('ftypisom', 4, 'ascii')
    else if (format === 'webm') bytes.set([0x1a, 0x45, 0xdf, 0xa3])
    else { bytes.write('RIFF', 0, 'ascii'); bytes.write('WAVE', 8, 'ascii') }
    const { uploadId } = await call<{ uploadId: string }>('canvas_export_upload', { action: 'begin', format, bytes: bytes.length })
    assert.ok(uploadId)
    for (let offset = 0; offset < bytes.length; offset += CANVAS_EXPORT_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + CANVAS_EXPORT_CHUNK_BYTES)
      const appended = await call<{ receivedBytes: number }>('canvas_export_upload', { action: 'append', uploadId, offset, data: chunk.toString('base64') })
      assert.equal(appended.receivedBytes, offset + chunk.length)
    }
    const input = { name: `export.${format}`, uploadId, x: 2000, y: 100, durationMs: 60_000 }
    const imported = await call<CanvasMediaResponse>(format === 'wav' ? 'canvas_import_audio' : 'canvas_import_video', { ...input, width: 1920, height: 1080 })
    const node = imported.document.nodes.find(node => node.id === imported.nodeIds[0])!
    assert.equal(node.type, format === 'wav' ? 'audio' : 'video')
    assert.ok(node.type === 'video' || node.type === 'audio')
    assert.ok(node.source)
    assert.deepEqual(readFileSync(join(workspace, '.monkeyai/design/test-canvas', node.source)), bytes)
    assert.deepEqual(imported.document.nodes.find(node => node.id === project.node.id), project.node, '原工程及草稿不能被大文件导出替代')
    await assert.rejects(canvas.importAudio('session', { ...input, uploadId }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_export_upload')
    if (format === 'mp4') await assert.rejects(canvas.importVideo('session', { name: 'external.mp4', dataUrl: `data:video/mp4;base64,${bytes.toString('base64')}`, x: 0, y: 0, width: 1920, height: 1080, durationMs: 60_000 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'canvas_video_too_large')
  }
  assert.equal(changes, 3, '只有完整媒体创建后通知画布，不能发布分块半成品')
})

test('images append to a video timeline and export as animated GIF', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-video-timeline-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Timeline' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const blank = (await canvas.createBlankVideo('session', { x: 10, y: 20, width: 320, height: 180 })).node
  const red = await sharp({ create: { width: 80, height: 80, channels: 4, background: '#ff0000' } }).png().toBuffer()
  const blue = await sharp({ create: { width: 80, height: 80, channels: 4, background: '#0000ff' } }).png().toBuffer()

  const first = await canvas.appendVideoImage('session', { nodeId: blank.id, name: 'red.png', dataUrl: `data:image/png;base64,${red.toString('base64')}` })
  const second = await canvas.appendVideoImage('session', { nodeId: blank.id, name: 'blue.png', dataUrl: `data:image/png;base64,${blue.toString('base64')}`, durationMs: 3_000 })
  assert.deepEqual(second.node.clips?.map(clip => [clip.title, clip.startMs, clip.durationMs]), [['red.png', 0, 100], ['blue.png', 100, 3_000]])
  assert.equal(first.node.empty, undefined)
  assert.equal(second.node.durationMs, 3_100)

  const exported = await canvas.exportVideoGif('session', blank.id)
  assert.match(exported.source, /^assets\/images\/.+\.gif$/)
  const metadata = await sharp(join(workspace, '.monkeyai/design/test-canvas', exported.source), { animated: true }).metadata()
  assert.equal(metadata.pages, 2)
  assert.deepEqual(metadata.delay, [100, 3_000])
})

test('local WAV imports become playable audio nodes and reject spoofed media', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-audio-import-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'audio' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Audio' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])

  const imported = await canvas.importAudio('session', { name: 'voice.wav', dataUrl: `data:audio/wav;base64,${wav.toString('base64')}`, x: 40, y: 80, durationMs: 4200 })
  assert.equal(imported.node.type, 'audio')
  assert.equal(imported.node.title, 'voice.wav')
  assert.equal(imported.node.durationMs, 4200)
  assert.deepEqual({ x: imported.node.x, y: imported.node.y, width: imported.node.width, height: imported.node.height }, { x: 40, y: 80, width: 480, height: 112 })
  assert.equal(imported.node.source.endsWith('.wav'), true)
  assert.equal(readFileSync(join(workspace, '.monkeyai/design/test-canvas', imported.node.source)).equals(wav), true)

  await assert.rejects(canvas.importAudio('session', { name: 'fake.wav', dataUrl: `data:audio/wav;base64,${Buffer.from('not audio').toString('base64')}`, x: 0, y: 0, durationMs: 1000 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_audio_import')
})

test('video projects default to blank webpage dimensions and retain explicit dimensions', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-media-project-size-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'prototype' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Media project sizes' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const html = (await canvas.createHtml('session', { empty: true, userInitiated: true })).node
  const project = (await canvas.createMediaProject('session', { projectKind: 'video', x: 12, y: 24 })).node
  assert.deepEqual([project.width, project.height], [html.width, html.height])
  assert.deepEqual([project.width, project.height], [1440, 900])
  const custom = (await canvas.createMediaProject('session', { projectKind: 'video', x: 0, y: 0, width: 1080, height: 1920 })).node
  assert.deepEqual([custom.width, custom.height], [1080, 1920])
  const audio = (await canvas.createMediaProject('session', { projectKind: 'audio', x: 0, y: 0 })).node
  assert.deepEqual([audio.width, audio.height], [560, 180])
})

test('media projects create typed tracks and append compatible media sequentially', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-media-project-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Media project' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const project = (await canvas.createMediaProject('session', { projectKind: 'video', x: 12, y: 24 })).node
  const text = (await canvas.createText('session', { x: 700, y: 24 })).node
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.from('video')])
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])

  const video = await canvas.appendMediaProject('session', { nodeId: project.id, kind: 'video', name: 'opening.mp4', dataUrl: `data:video/mp4;base64,${mp4.toString('base64')}`, durationMs: 3_000 })
  const audio = await canvas.appendMediaProject('session', { nodeId: project.id, kind: 'audio', name: 'music.wav', dataUrl: `data:audio/wav;base64,${wav.toString('base64')}`, durationMs: 5_000 })
  const second = await canvas.appendMediaProject('session', { nodeId: project.id, kind: 'video', name: 'ending.mp4', dataUrl: `data:video/mp4;base64,${mp4.toString('base64')}`, durationMs: 2_000 })

  assert.deepEqual(project.tracks.map(track => track.kind), ['video'], '新建的视频工程默认只摆一条视频轨道')
  assert.equal(text.type, 'text')
  assert.equal(text.content, '')
  assert.equal(text.contentFormat, 'markdown')
  assert.deepEqual([text.width, text.height, text.fontSize], [280, 180, 14])
  assert.equal(video.clip.startMs, 0)
  assert.equal(audio.clip.startMs, 0)
  assert.equal(second.clip.startMs, 3_000)
  assert.equal(second.node.durationMs, 5_000)
  assert.deepEqual(second.node.tracks.find(track => track.kind === 'video')?.clips.map(clip => clip.kind), ['video', 'video'])
  assert.deepEqual(second.node.tracks.map(track => track.kind), ['video', 'audio'], '音频轨道在收下第一段音频时才建')
  assert.equal(second.node.tracks[1]?.name, '音频轨道 1', '按需新建的轨道沿用「音频轨道 N」命名')

  const audioProject = (await canvas.createMediaProject('session', { projectKind: 'audio', x: 0, y: 0 })).node
  await assert.rejects(canvas.appendMediaProject('session', { nodeId: audioProject.id, kind: 'video', name: 'clip.mp4', dataUrl: `data:video/mp4;base64,${mp4.toString('base64')}`, durationMs: 1_000 }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_media_project_target')
})

test('layer groups fill empty anchors and sit beside occupied anchors', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-layer-container-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas' } }) } as unknown as DesignSessions
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Layers' })
  const canvas = new DesignCanvasService(sessions, canvases)
  writeFileSync(join(workspace, 'layer.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>')

  const blank = (await canvas.createBlankImage('session', { x: 5, y: 6 })).node
  const filled = await canvas.createLayerGroup('session', { replaceNodeId: blank.id, layers: [{ sourcePath: 'layer.svg', title: 'Layer' }] })
  assert.equal(filled.nodes[0]?.id, blank.id)
  assert.equal(filled.document.nodes.length, 1)

  const occupied = (await canvas.createImage('session', { sourcePath: 'layer.svg', title: 'Occupied', x: 200, y: 100, width: 100, height: 100 })).node
  const adjacent = await canvas.createLayerGroup('session', { replaceNodeId: occupied.id, placeBeside: true, layers: [{ sourcePath: 'layer.svg', title: 'Adjacent' }] })
  assert.notEqual(adjacent.nodes[0]?.id, occupied.id)
  assert.equal(adjacent.document.nodes.length, 3)
  assert.ok(adjacent.document.nodes.some(node => node.id === occupied.id), 'occupied source image must remain')
  assert.deepEqual({ x: adjacent.nodes[0]?.x, y: adjacent.nodes[0]?.y }, { x: occupied.x + occupied.width + 32, y: occupied.y })

  const replaced = await canvas.createLayerGroup('session', { replaceNodeId: occupied.id, replaceOccupied: true, layers: [{ sourcePath: 'layer.svg', title: 'Processed layer' }] })
  assert.equal(replaced.nodes[0]?.id, occupied.id)
  assert.equal(replaced.document.nodes.length, 3, 'layer output replaces the prepared copy in place')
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
