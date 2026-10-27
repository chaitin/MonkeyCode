import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capturePreview, type RenderHtml } from './render.ts'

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
