import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { CanvasStore } from '../canvas/store.ts'
import { DesignCanvasService } from '../canvas/service.ts'
import type { DesignSessions } from '../sessions.ts'
import { capturePreview, type RenderHtml } from './render.ts'

test('image-only capture reaches the renderer and saves an independent composite', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'canvas-preview-images-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(cwd, { id: 'canvas', title: 'Banner' })
  const sessions = { context: async () => ({ cwd, payload: { canvasId: 'canvas', designType: 'image' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, canvases)
  const backgroundSource = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#123456"/></svg>'
  const logoSource = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#ff0000"/></svg>'
  writeFileSync(join(cwd, 'background.svg'), backgroundSource)
  writeFileSync(join(cwd, 'logo.svg'), logoSource)
  const background = await canvas.createImage('session', { sourcePath: 'background.svg', x: 100, y: 200, width: 600, height: 200 })
  const logo = await canvas.createImage('session', { sourcePath: 'logo.svg', x: 120, y: 210, width: 80, height: 40 })
  await canvas.apply('session', { type: 'node.update', nodeId: logo.node.id, patch: { type: 'image', x: 120, y: 210 } })
  const originals = canvases.get({ workspace: cwd, canvasId: 'canvas' }).nodes
  const png = await sharp(Buffer.from(backgroundSource)).composite([{ input: Buffer.from(logoSource), left: 20, top: 10 }]).png().toBuffer()
  let rendered: Parameters<RenderHtml>[0] | undefined
  const result = await capturePreview({
    canvas, sessions, log: () => {}, sessionId: 'session', nodeId: background.node.id,
    includeNodeIds: [background.node.id, logo.node.id], compositeMode: 'current',
    render: async value => { rendered = value; return 'data:image/png;base64,' + png.toString('base64') },
  })

  assert.ok(rendered)
  assert.deepEqual([rendered.width, rendered.height], [600, 200])
  assert.equal(rendered.html.match(/<img /g)?.length, 2, 'a repeated primary node is not rendered twice')
  assert.match(rendered.html, /left:20px;top:10px;width:80px;height:40px/)
  assert.doesNotMatch(rendered.html, /<iframe/)
  assert.equal(result.failureReason, undefined)
  assert.ok(result.previewPath)
  assert.ok(result.outputPath)
  assert.ok(result.compositeNode)
  assert.deepEqual([result.compositeNode.width, result.compositeNode.height], [600, 200])
  assert.deepEqual(
    result.document.nodes.filter(node => node.id !== result.compositeNode!.id),
    originals.map(node => node.id === background.node.id ? { ...node, preview: result.compositeNode!.preview } : node),
  )
  assert.equal(readFileSync(join(cwd, '.monkeyai/design/canvas', background.node.source), 'utf8'), backgroundSource)
  assert.equal(readFileSync(join(cwd, '.monkeyai/design/canvas', logo.node.source), 'utf8'), logoSource)
})

test('standalone HTML captures preserve intrinsic layout while scaling the whole page', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'canvas-preview-size-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const html = '<!doctype html><style>body{margin:0;width:1920px;height:1080px}</style><h1 title="a&b">右下角</h1>'
  writeFileSync(join(cwd, 'index.html'), html)
  for (const dimensions of [
    { width: 960, height: 540, contentWidth: 1920, contentHeight: 1080 },
    { width: 8192, height: 4608, contentWidth: 8192, contentHeight: 4608 },
    { width: 8192, height: 32, contentWidth: 8192, contentHeight: 32 },
  ]) {
    let rendered: Parameters<RenderHtml>[0] | undefined
    const result = { previewPath: 'preview.png' }
    const logs: string[] = []
    const input = {
      log: (line: string) => logs.push(line),
      canvas: { previewTarget: async () => ({ path: 'index.html', ...dimensions }), savePreview: async () => result },
      sessions: { context: async () => ({ cwd }) },
      render: async (value: Parameters<RenderHtml>[0]) => { rendered = value; return 'data:image/png;base64,AA==' },
      sessionId: 'session', nodeId: 'html',
    } as unknown as Parameters<typeof capturePreview>[0]
    assert.equal(await capturePreview(input), result)
    const events = logs.map(line => JSON.parse(line.slice('[preview-trace] '.length)))
    assert.ok(events.some(event => event.stage === 'save-preview' && event.status === 'done'))
    assert.ok(events.every(event => event.request_id === rendered!.requestId))
    assert.ok(!logs.join('').includes('右下角'))
    const scale = Math.min(1, 4096 / dimensions.width, 4096 / dimensions.height)
    assert.equal(rendered!.width, dimensions.width * scale)
    assert.equal(rendered!.height, dimensions.height * scale)
    assert.ok(rendered!.html.includes(`width:${dimensions.contentWidth}px;height:${dimensions.contentHeight}px;transform:scale(0.5,0.5)`))
    assert.match(rendered!.html, /srcdoc="[^\"]*title=&quot;a&amp;b&quot;/)
  }
})
