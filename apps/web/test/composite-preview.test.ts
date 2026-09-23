import assert from 'node:assert/strict'
import test from 'node:test'
import { compositePreview } from '../src/entities/design-canvas/composite-preview.ts'

test('composite preview preserves image transforms and scales intrinsic HTML content', async () => {
  const html = await compositePreview({
    requestId: 'preview-1',
    sessionId: 'session-1',
    nodeId: 'text',
    path: 'text.html',
    width: 900,
    height: 700,
    compositeMode: 'current',
    layers: [
      { nodeId: 'image', type: 'image', path: 'image.jpg', x: 20, y: 30, width: 600, height: 400, zIndex: 0, rotation: 30, flipX: true, opacity: 0.6, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } },
      { nodeId: 'text', type: 'html', path: 'text.html', x: 20, y: 30, width: 600, height: 400, zIndex: 1, contentWidth: 1200, contentHeight: 800 },
    ],
  }, async path => path.endsWith('.html')
    ? { path, kind: 'html', content: '<!doctype html><h1>Poster</h1>' }
    : { path, kind: 'image', imageUrl: 'data:image/png;base64,AA==' })

  assert.match(html, /rotate\(30deg\) scale\(-1,1\)/)
  assert.match(html, /opacity:0\.6/)
  assert.match(html, /left:-20%;top:-33\.333333333333336%;width:200%;height:166\.66666666666669%/)
  assert.match(html, /width:1200px;height:800px;transform:scale\(0\.5,0\.5\)/)
})
