/**
 * [INPUT]: 原始 SVG 素材、下载链接替身与阿拉伯语词表。
 * [OUTPUT]: 验证源文件直存与错误格式的本地化提示。
 * [POS]: 画布 SVG 下载契约回归，原始字节和用户文件名都须保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { initTestI18n } from './helpers/load-source.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { canDownloadSvg, downloadCanvasImage } from '../src/features/design-canvas/download-image.ts'

const svgNode = { id: 'logo', type: 'image' as const, source: 'assets/images/logo.svg', title: 'Logo', x: 0, y: 0, width: 100, height: 100, zIndex: 0 }

test('SVG source is downloadable without rasterizing or renaming another image', async () => {
  const { t: translate } = await initTestI18n('ar')
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const previousDocument = globalThis.document, previousParser = globalThis.DOMParser
  const previousCreate = URL.createObjectURL, previousRevoke = URL.revokeObjectURL, previousTimeout = globalThis.setTimeout
  let saved: Blob | undefined, downloaded = ''
  try {
    globalThis.document = dom.window.document
    globalThis.DOMParser = dom.window.DOMParser
    URL.createObjectURL = blob => { assert.ok(blob instanceof Blob); saved = blob; return 'blob:logo' }
    URL.revokeObjectURL = () => {}
    globalThis.setTimeout = ((callback: () => void) => { callback(); return 0 }) as typeof setTimeout
    dom.window.HTMLAnchorElement.prototype.click = function () { downloaded = this.download }
    assert.equal(canDownloadSvg(svgNode), true)
    assert.equal(canDownloadSvg({ ...svgNode, source: 'assets/images/logo.png' }), false)
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 0h100v100z"/></svg>'
    await downloadCanvasImage(svgNode, [], '.monkeyai/design/test', async path => {
      assert.equal(path, '.monkeyai/design/test/assets/images/logo.svg')
      return new Blob([source], { type: 'image/svg+xml' })
    }, 'svg', translate)
    assert.equal(downloaded, 'Logo.svg')
    assert.equal(await saved?.text(), source)
    await assert.rejects(downloadCanvasImage({ ...svgNode, source: 'assets/images/logo.png' }, [], '', async () => { throw new Error('should not read') }, 'svg', translate), /ملف|الملف/)
  } finally {
    globalThis.document = previousDocument
    globalThis.DOMParser = previousParser
    URL.createObjectURL = previousCreate
    URL.revokeObjectURL = previousRevoke
    globalThis.setTimeout = previousTimeout
    dom.window.close()
  }
})
