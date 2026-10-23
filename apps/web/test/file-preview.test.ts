/**
 * [INPUT]: 依赖 node:test、JSDOM 与普通文件 HTML 滚动封装。
 * [OUTPUT]: 验证根页面、顶层溢出容器及动态内容可滚动，保留文件尺寸和内部裁切。
 * [POS]: web/test 的普通文件预览回归；真实滚轮行为见 file-preview.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { htmlPreviewDocument, scrollableHtmlPreview } from '../src/shared/file-preview.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
const tick = () => new Promise(resolve => setImmediate(resolve))
function preview(t: TestContext, content: string) {
  const dom = new JSDOM(htmlPreviewDocument(scrollableHtmlPreview(content)), { runScripts: 'dangerously' })
  t.after(() => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close() })
  return dom.window
}

test('file previews unlock both axes without resizing the original fixed page', async t => {
  const original = '<!doctype html><html style="overflow:hidden!important"><head></head><body style="overflow:clip!important;width:1440px;height:1200px"><main>page</main></body></html>'
  const window = preview(t, original)
  await tick()
  const { document } = window
  assert.equal(document.documentElement.style.getPropertyValue('overflow'), 'auto')
  assert.equal(document.documentElement.style.getPropertyPriority('overflow'), 'important')
  assert.equal(document.body.style.getPropertyValue('overflow'), 'visible')
  assert.equal(document.body.style.width, '1440px')
  assert.equal(document.body.style.height, '1200px')
  assert.equal(document.documentElement.style.getPropertyValue('zoom'), '')
  assert.equal(document.body.style.transform, '')
  assert.doesNotMatch(original, /data-monkeyai-file-scroll/)
})

test('only clipped overflowing top-level containers are unlocked and later content is checked', async t => {
  const window = preview(t, '<html><body><main style="overflow-x:hidden;overflow-y:hidden;width:100%;height:100%"><div id="crop" style="overflow:hidden">crop</div></main><aside style="overflow:hidden">small</aside><section style="overflow:auto">scroll</section></body></html>')
  await tick()
  const main = window.document.querySelector('main')
  const section = window.document.querySelector('section')
  for (const el of [main, section]) {
    for (const [key, value] of Object.entries({ clientWidth: 400, clientHeight: 300, scrollWidth: 1440, scrollHeight: 1200 })) {
      Object.defineProperty(el, key, { configurable: true, value })
    }
  }
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(main.style.overflowX, 'auto')
  assert.equal(main.style.overflowY, 'auto')
  assert.equal(main.style.width, '100%')
  assert.equal(main.style.height, '100%')
  assert.equal(window.getComputedStyle(window.document.querySelector('#crop')).overflow, 'hidden')
  assert.equal(window.getComputedStyle(window.document.querySelector('aside')).overflow, 'hidden')
  assert.equal(section.getAttribute('style'), 'overflow:auto')
  const late = window.document.createElement('article')
  late.style.overflowX = 'clip'
  late.style.overflowY = 'clip'
  for (const [key, value] of Object.entries({ clientWidth: 400, clientHeight: 300, scrollWidth: 800, scrollHeight: 600 })) {
    Object.defineProperty(late, key, { value })
  }
  window.document.body.append(late)
  await tick()
  assert.equal(late.style.overflowX, 'auto')
  assert.equal(late.style.overflowY, 'auto')
})
