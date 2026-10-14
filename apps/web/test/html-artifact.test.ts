import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { SessionFilePreview } from '@monkeyai/protocol'
import { canvasFrameDocument, hydrateHtmlAssets, presentPrototypeMedia } from '../src/entities/design-canvas/html-artifact.ts'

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
  assert.match(result, /url\(&quot;data:image\/png;base64,GLOW&quot;\)/)
})

test('does not read remote, absolute, data, or parent artifact references', async () => {
  const content = '<img src="https://example.invalid/a.png"><img src="/root.png"><img src="data:image/png;base64,A"><img src="../outside.png">'
  let reads = 0
  const result = await hydrateHtmlAssets('.monkeyai/design/canvas/artifacts/node/index.html', content, async path => { reads++; return image(path, 'X') })
  assert.equal(reads, 0)
  assert.equal(result, content)
})

test('ignores inert HTML and CSS examples without reading or rewriting their references', async () => {
  const inert = `<!-- <img src="assets/comment.png"> -->
<script>const example = '<img src="assets/script.png">'; const css = 'url(assets/script-css.png)';</script>
<textarea><img src="assets/textarea.png"></textarea>
<title>url(assets/title.png)</title>
<div data-src="assets/data.png" title="src='assets/title-attribute.png'">url(assets/text.png)</div>
<style>/* url(assets/css-comment.png) */ .example::before { content: "url(assets/css-string.png)"; }</style>`
  let reads = 0
  const result = await hydrateHtmlAssets('artifacts/page/index.html', inert, async path => { reads++; return { path, kind: 'unavailable', reason: 'missing' } })
  assert.equal(reads, 0)
  assert.equal(result, inert)
})

test('hydrates real tag attributes and CSS while preserving matching examples verbatim', async () => {
  const untouched = '<!-- <img src="assets/real.png"> --><script>const image = \'<img src="assets/real.png">\';</script>'
  const content = `${untouched}<img src=assets/real.png><template><img src="assets/real.png"></template><video poster='assets/real.png'></video><style>.hero {background:url(assets/real.png)}</style><div style="background:url('assets/real.png')"></div><div style='background:url("assets/real.png")'></div>`
  const requested: string[] = []
  const result = await hydrateHtmlAssets('artifacts/page/index.html', content, async path => { requested.push(path); return image(path, 'REAL') })
  assert.deepEqual(requested, ['artifacts/page/assets/real.png'])
  assert.ok(result.includes(untouched))
  assert.match(result, /<img src="data:image\/png;base64,REAL">/)
  assert.match(result, /<style>\.hero \{background:url\("data:image\/png;base64,REAL"\)\}<\/style>/)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(result)
  try {
    const divs = dom.window.document.querySelectorAll('div')
    assert.equal(divs[0].getAttribute('style'), 'background:url("data:image/png;base64,REAL")')
    assert.equal(divs[1].getAttribute('style'), 'background:url("data:image/png;base64,REAL")')
    assert.equal(dom.window.document.querySelector('video').getAttribute('poster'), 'data:image/png;base64,REAL')
    assert.equal(dom.window.document.querySelector('template').content.querySelector('img').getAttribute('src'), 'data:image/png;base64,REAL')
  } finally { dom.window.close() }
})

test('large local images use protected links without losing HTML and CSS references', async () => {
  const entry = '.monkeyai/design/canvas/artifacts/node/index.html'
  const linked: string[] = []
  const result = await hydrateHtmlAssets(entry, '<img src="assets/large.png"><div style="background:url(assets/large.png)"></div>', async path => ({ path, kind: 'unavailable', reason: 'too_large' }), async path => {
    linked.push(path)
    return 'http://127.0.0.1:3210/files/session.signature/assets/large.png'
  })
  assert.deepEqual(linked, ['.monkeyai/design/canvas/artifacts/node/assets/large.png'])
  assert.match(result, /src="http:\/\/127\.0\.0\.1:3210\/files\/session\.signature\/assets\/large\.png"/)
  assert.match(result, /url\(&quot;http:\/\/127\.0\.0\.1:3210\/files\/session\.signature\/assets\/large\.png&quot;\)/)
  for (const passThrough of [false, true]) {
    const framed = canvasFrameDocument(result, passThrough)
    assert.match(framed, /http:\/\/127\.0\.0\.1:\*\/files\//)
    assert.doesNotMatch(framed, /http:\/\/127\.0\.0\.1:\*;/)
  }
})

test('missing, oversized without fallback, and failed image reads are explicit failures', async () => {
  const entry = 'artifacts/node/index.html', html = '<img src="assets/photo.png">'
  for (const reason of ['missing', 'too_large'] as const) {
    await assert.rejects(hydrateHtmlAssets(entry, html, async path => ({ path, kind: 'unavailable', reason })), new RegExp(reason))
  }
  await assert.rejects(hydrateHtmlAssets(entry, html, async () => { throw new Error('read failed') }), /图片资源读取失败/)
  await assert.rejects(hydrateHtmlAssets(entry, html, async path => ({ path, kind: 'unavailable', reason: 'too_large' }), async () => { throw new Error('link failed') }), /link failed/)
  for (const url of ['https://example.invalid/files/photo.png', 'http://127.0.0.1:3210/admin', 'http://user:password@127.0.0.1:3210/files/photo.png']) {
    await assert.rejects(hydrateHtmlAssets(entry, html, async path => ({ path, kind: 'unavailable', reason: 'too_large' }), async () => url), /图片资源链接无效/)
  }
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

