/**
 * [INPUT]: 使用隔离画布、日语词表和可控 Blob，读取原图下载入口。
 * [OUTPUT]: 核对原图、标注位图和原始 SVG 的导出内容与资源释放。
 * [POS]: 画布图片下载的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { ImageCanvasNode } from '@monkeyai/protocol'
import { downloadCanvasImage } from '../src/features/design-canvas/download-image.ts'

import { initTestI18n } from './helpers/load-source.ts'

const { t: translate } = await initTestI18n('ja-JP')
const poster: ImageCanvasNode = { id: 'poster', type: 'image', title: '合成海报', source: 'assets/images/poster.png', preview: 'previews/poster.png', compositeKey: 'align:bg,text', x: 0, y: 0, width: 1080, height: 1440, zIndex: 1 }

function fixture(t: TestContext, decodeFails = false) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const previousDocument = globalThis.document, previousImage = globalThis.Image, previousParser = globalThis.DOMParser
  globalThis.document = dom.window.document
  globalThis.DOMParser = dom.window.DOMParser
  const calls: Array<[string, ...unknown[]]> = []
  const blobs: Blob[] = [], revoked: string[] = [], downloads: string[] = []
  const canvases: HTMLCanvasElement[] = []
  class DecodedImage {
    naturalWidth = 2160
    naturalHeight = 2880
    onload?: () => void
    onerror?: () => void
    set src(url: string) {
      assert.match(url, /^blob:download-/)
      queueMicrotask(() => decodeFails ? this.onerror?.() : this.onload?.())
    }
  }
  globalThis.Image = DecodedImage as unknown as typeof Image
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return `blob:download-${blobs.length}` })
  t.mock.method(URL, 'revokeObjectURL', (url: string) => revoked.push(url))
  t.mock.method(globalThis, 'setTimeout', (callback: () => void) => { callback(); return 0 })
  dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloads.push(this.download) }
  dom.window.HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    canvases.push(this)
    return {
      ...Object.fromEntries(['fillRect', 'translate', 'rotate', 'scale', 'save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'clip', 'drawImage', 'arc', 'ellipse', 'rect', 'stroke', 'fill', 'fillText'].map(name => [name, (...args: unknown[]) => calls.push([name, ...args])])),
      measureText: () => ({ actualBoundingBoxAscent: 120, actualBoundingBoxDescent: 16, actualBoundingBoxLeft: 0 }),
    }
  }
  dom.window.HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type: string) { callback(new Blob(['encoded'], { type })) }
  t.after(() => {
    globalThis.document = previousDocument
    globalThis.Image = previousImage
    globalThis.DOMParser = previousParser
    dom.window.close()
  })
  return { calls, blobs, revoked, downloads, canvases }
}

test('large image downloads read the original blob, not its thumbnail, for every raster format', async t => {
  const f = fixture(t)
  const original = new Blob([new Uint8Array(13 * 1024 * 1024)], { type: 'image/png' })
  for (const format of ['png', 'jpg', 'webp'] as const) {
    const start = f.blobs.length
    await downloadCanvasImage(poster, [], '.monkeyai/design/s', async path => {
      assert.equal(path, '.monkeyai/design/s/assets/images/poster.png')
      return original
    }, format, translate)
    assert.equal(f.blobs[start], original)
    assert.equal(f.canvases.at(-1)?.width, 2160)
    assert.equal(f.canvases.at(-1)?.height, 2880)
    assert.equal(f.blobs.at(-1)?.type, format === 'jpg' ? 'image/jpeg' : `image/${format}`)
    assert.equal(f.downloads.at(-1), `合成海报.${format}`)
  }
  assert.equal(f.calls.filter(([name]) => name === 'fillRect').length, 1, 'only JPEG is flattened onto white')
  assert.equal(f.revoked.length, f.blobs.length, 'source and download Blob URLs are released')
})

test('file-channel image exports preserve crop, rotation, flips and mask operations', async t => {
  const f = fixture(t)
  const node: ImageCanvasNode = { ...poster, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, rotation: 90, flipX: true, mask: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1 }] }
  await downloadCanvasImage(node, [], '', async () => new Blob(['original'], { type: 'image/png' }), 'png', translate)
  assert.ok(f.calls.some(([name, angle]) => name === 'rotate' && angle === Math.PI / 2))
  assert.ok(f.calls.some(([name, x, y]) => name === 'scale' && x === -1 && y === 1))
  assert.ok(f.calls.some(([name]) => name === 'clip'))
  const draw = f.calls.find(([name]) => name === 'drawImage')!
  assert.deepEqual(draw.slice(2), [540, 720, 1080, 1440, -540, -720, 1080, 1440])
  assert.equal(f.calls.some(([name]) => name === 'fillRect'), false, 'PNG keeps its alpha channel')
})

test('raster downloads paint editable marks on top and SVG source stays unmarked', async t => {
  const f = fixture(t)
  const marked = { ...poster, markups: [
    { id: 'stroke-1', kind: 'brush' as const, color: '#E23D3D', size: 0.02, opacity: 1, points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.5 }] },
    { id: 'label-1', kind: 'text' as const, color: '#111111', x: 0.1, y: 0.1, width: 0.3, height: 0.08, text: '新品', fontSize: 0.05, fontWeight: 600 as const },
  ] }
  await downloadCanvasImage(marked, [], '', async () => new Blob(['original'], { type: 'image/png' }), 'png', translate)
  assert.ok(f.calls.some(([name]) => name === 'stroke'))
  assert.deepEqual(f.calls.find(([name]) => name === 'fillText')?.slice(1, 2), ['\u2068新品\u2069'])
  assert.equal(marked.markups[1]!.text, '新品')
  f.calls.length = 0
  await downloadCanvasImage({ ...marked, source: 'assets/images/poster.svg' }, [], '', async () => new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' }), 'svg', translate)
  assert.equal(f.calls.some(([name]) => name === 'fillText'), false)
})

test('failed original decoding releases its Blob URL and creates no download', async t => {
  const f = fixture(t, true)
  await assert.rejects(downloadCanvasImage(poster, [], '', async () => new Blob(['broken']), 'png', translate), /画像を読み込めませんでした/)
  assert.deepEqual(f.revoked, ['blob:download-1'])
  assert.deepEqual(f.downloads, [])
})
