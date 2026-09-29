import test from 'node:test'
import assert from 'node:assert/strict'
import type { SessionFilePreview } from '@monkeyai/protocol'
import { canvasFrameDocument, hydrateHtmlAssets, presentPrototypeMedia } from '../src/entities/design-canvas/html-artifact.ts'
import { compositePreview } from '../src/entities/design-canvas/composite-preview.ts'

const image = (path: string, value: string): SessionFilePreview => ({ path, kind: 'image', imageUrl: `data:image/png;base64,${value}` })

test('hydrates local poster images in HTML attributes and inline CSS', async () => {
  const entry = '.monkeyai/design/canvas/artifacts/node/index.html'
  const requested: string[] = []
  const content = '<img src="assets/base.png"><div style="background:url(\'assets/glow.png\')"></div>'
  const result = await hydrateHtmlAssets(entry, content, async path => {
    requested.push(path)
    return image(path, path.endsWith('base.png') ? 'BASE' : 'GLOW')
  })
  assert.deepEqual(requested.sort(), [
    '.monkeyai/design/canvas/artifacts/node/assets/base.png',
    '.monkeyai/design/canvas/artifacts/node/assets/glow.png',
  ])
  assert.match(result, /src="data:image\/png;base64,BASE"/)
  assert.match(result, /url\("data:image\/png;base64,GLOW"\)/)
})

test('does not read remote, absolute, data, or parent artifact references', async () => {
  const content = '<img src="https://example.invalid/a.png"><img src="/root.png"><img src="data:image/png;base64,A"><img src="../outside.png">'
  let reads = 0
  const result = await hydrateHtmlAssets('.monkeyai/design/canvas/artifacts/node/index.html', content, async path => { reads++; return image(path, 'X') })
  assert.equal(reads, 0)
  assert.equal(result, content)
})

test('prototype preview strips video controls without changing template playback', () => {
  const source = '<head><title>Mind</title></head><video class="bust-v" muted playsinline src="https://cdn.example/figure.mp4"></video>'
  const kept = presentPrototypeMedia(source)
  assert.match(kept, /src="https:\/\/cdn\.example\/figure\.mp4"/)
  assert.match(kept, /\bmuted\b/)
  assert.doesNotMatch(kept.match(/<video\b[^>]*>/i)?.[0] ?? '', /\bautoplay\b/i)
  const result = presentPrototypeMedia('<head></head><video controls src="preview.mp4"></video>')
  const video = result.match(/<video\b[^>]*>/i)?.[0] ?? ''
  assert.doesNotMatch(video, /\scontrols\b/i)
  assert.doesNotMatch(video, /\bautoplay\b/i)
  assert.equal(presentPrototypeMedia(result), result)
})

test('canvas container lets a prototype page run and treats it as having no pointer', () => {
  const page = '<head><title>Mind</title></head><video class="bust-v" muted playsinline src="https://cdn.example/figure.mp4"></video>'
  const framed = canvasFrameDocument(page)
  assert.match(framed, /script-src 'unsafe-inline'/)
  assert.match(framed, /data-canvas-presentation/)
  assert.match(framed, /canvasArmed/)
  assert.doesNotMatch(framed, /data-canvas-layer-reset/)
  const overlay = canvasFrameDocument(page, true)
  assert.doesNotMatch(overlay, /script-src/)
  assert.match(overlay, /data-canvas-layer-reset/)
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
