import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionFilePreview } from '@monkeyai/protocol'
import { compositePreview } from './composite.ts'

const image = (path: string, value: string): SessionFilePreview => ({ path, kind: 'image', imageUrl: `data:image/png;base64,${value}` })

test('composite source errors retain the failed path and preview reason', async () => {
  await assert.rejects(compositePreview({
    requestId: 'preview', sessionId: 'session', nodeId: 'image', path: 'large.png', width: 320, height: 240,
    layers: [{ nodeId: 'image', type: 'image', path: 'large.png', x: 0, y: 0, width: 320, height: 240, zIndex: 0 }],
  }, async path => ({ path, kind: 'unavailable', reason: 'too_large' })), /canvas_preview_source_unavailable \(too_large\): large\.png/)
})

test('composes image-only layers while preserving each image geometry', async () => {
  const html = await compositePreview({
    requestId: 'preview', sessionId: 'session', nodeId: 'background', path: 'background.png', width: 600, height: 200,
    compositeMode: 'current',
    layers: [
      { nodeId: 'background', type: 'image', path: 'background.png', x: 0, y: 0, width: 600, height: 200, zIndex: 0 },
      { nodeId: 'logo', type: 'image', path: 'logo.png', x: 20, y: 10, width: 80, height: 40, zIndex: 1, rotation: 15, flipY: true, opacity: 0.8, mask: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] },
    ],
  }, async path => image(path, path === 'background.png' ? 'BACKGROUND' : 'LOGO'))

  assert.match(html, /data-canvas-preview-layer="background"[^>]*left:0px;top:0px;width:600px;height:200px;z-index:0/)
  assert.match(html, /data-canvas-preview-layer="logo"[^>]*left:20px;top:10px;width:80px;height:40px;z-index:1/)
  assert.match(html, /rotate\(15deg\) scale\(1,-1\)/)
  assert.match(html, /opacity:0\.8;overflow:hidden;clip-path:polygon\(0% 0%,100% 0%,0% 100%\)/)
  assert.match(html, /src="data:image\/png;base64,BACKGROUND"/)
  assert.match(html, /src="data:image\/png;base64,LOGO"/)
  assert.doesNotMatch(html, /<iframe/)
})

test('composes multiple isolated HTML layers with either an image or HTML primary', async () => {
  for (const nodeId of ['background', 'title', 'caption']) {
    const html = await compositePreview({
      requestId: 'preview', sessionId: 'session', nodeId, path: nodeId === 'background' ? 'background.png' : nodeId + '.html', width: 600, height: 200,
      layers: [
        { nodeId: 'background', type: 'image', path: 'background.png', x: 0, y: 0, width: 600, height: 200, zIndex: 0 },
        { nodeId: 'title', type: 'html', path: 'title.html', x: 10, y: 10, width: 300, height: 100, zIndex: 1, contentWidth: 600, contentHeight: 200 },
        { nodeId: 'caption', type: 'html', path: 'caption.html', x: 20, y: 120, width: 200, height: 40, zIndex: 2 },
      ],
    }, async path => path.endsWith('.html')
      ? { path, kind: 'html', content: '<!doctype html><h1>' + path + '</h1>' }
      : image(path, 'BACKGROUND'))

    assert.equal(html.match(/<iframe /g)?.length, 2)
    assert.match(html, /&lt;h1&gt;title\.html&lt;\/h1&gt;/)
    assert.match(html, /&lt;h1&gt;caption\.html&lt;\/h1&gt;/)
    assert.match(html, /width:600px;height:200px;transform:scale\(0\.5,0\.5\)/)
    assert.match(html, /left:20px;top:120px;width:200px;height:40px;z-index:2/)
  }
})

test('rejects a composite that does not contain its primary node', async () => {
  await assert.rejects(compositePreview({
    requestId: 'preview', sessionId: 'session', nodeId: 'missing', path: 'background.png', width: 600, height: 200,
    layers: [{ nodeId: 'background', type: 'image', path: 'background.png', x: 0, y: 0, width: 600, height: 200, zIndex: 0 }],
  }, async path => image(path, 'BACKGROUND')), /canvas_preview_composite_unsupported/)
})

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

test('isolates poster HTML while composing it over image layers', async () => {
  const entry = '.monkeyai/design/canvas/artifacts/text/index.html'
  const background = '.monkeyai/design/canvas/assets/images/background.png'
  const result = await compositePreview({
    requestId: 'request-1', sessionId: 'session-1', nodeId: 'text', path: entry, width: 1080, height: 1080,
    layers: [
      { nodeId: 'background', type: 'image', path: background, x: 0, y: 0, width: 1080, height: 1080, zIndex: 0 },
      { nodeId: 'text', type: 'html', path: entry, x: 0, y: 0, width: 1080, height: 1080, zIndex: 1 },
    ],
  }, async path => path === entry
    ? { path, kind: 'html', content: '<style>html,body{width:1080px;height:1080px}</style><h1 title="a&b">神仙水</h1>' }
    : image(path, 'BACKGROUND'))

  // 每层都包在带位置、旋转、透明度的 div 里：图片层是 div > img，主体海报是 div > iframe
  assert.match(result, /<div data-canvas-preview-layer="background"[^>]*><img /)
  assert.match(result, /<div data-canvas-preview-primary[^>]*><iframe /)
  assert.match(result, /srcdoc="[^"]*&lt;h1 title=&quot;a&amp;b&quot;&gt;神仙水&lt;\/h1&gt;[^"]*"/)
  assert.doesNotMatch(result, /<body><h1/)
})
