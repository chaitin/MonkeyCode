import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canHandleCanvasWheel } from '../src/features/design-canvas/canvas-wheel.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

function fixture() {
  const dom = createMarkdownDom()
  document.body.innerHTML = '<div id="viewport"><div class="design-canvas-world"><div data-canvas-node><span>容器表面</span><svg><path /></svg><iframe></iframe></div></div></div>'
  const viewport = document.querySelector('#viewport')!
  const node = viewport.querySelector('[data-canvas-node]')!
  return { dom, viewport, node }
}

test('canvas wheel accepts only background and world surfaces, not overlays or portals', t => {
  const { dom, viewport, node } = fixture()
  t.after(() => dom.close())
  for (const target of [viewport, node, ...node.querySelectorAll('*'), node.querySelector('span')!.firstChild]) {
    assert.equal(canHandleCanvasWheel(target, viewport), true)
  }
  for (const className of ['design-canvas-layer-panel', 'design-canvas-group-breadcrumb', 'design-help-panel', 'video-trim-backdrop', 'audio-trim-backdrop', 'video-watermark-backdrop', 'design-background-composer', 'new-floating-panel']) {
    const overlay = document.createElement('div')
    overlay.className = className
    overlay.innerHTML = '<span>面板内容</span>'
    viewport.append(overlay)
    assert.equal(canHandleCanvasWheel(overlay.firstElementChild, viewport), false, className)
  }
  const portal = document.createElement('div')
  portal.innerHTML = '<span>弹层</span>'
  document.body.append(portal)
  assert.equal(canHandleCanvasWheel(portal.firstElementChild, viewport), false)
  assert.equal(canHandleCanvasWheel(null, viewport), false)
})

test('canvas wheel leaves controls and nested SVG/text in controls to native handling', t => {
  const { dom, viewport, node } = fixture()
  t.after(() => dom.close())
  for (const markup of ['<input>', '<textarea></textarea>', '<select></select>', '<button><svg><path /></svg></button>', '<a href="#"><span>链接</span></a>', '<div contenteditable="true"><p>输入</p></div>', '<div contenteditable=""><span>输入</span></div>', '<div contenteditable="plaintext-only">输入</div>', '<form><span>表单</span></form>', ...['dialog', 'menu', 'listbox', 'toolbar', 'slider'].map(role => `<div role="${role}"><span>控件</span></div>`)]) {
    node.innerHTML = markup
    for (const target of node.querySelectorAll('*')) assert.equal(canHandleCanvasWheel(target, viewport), false, markup)
  }
  node.innerHTML = '<div contenteditable="false"><span>只读表面</span></div>'
  assert.equal(canHandleCanvasWheel(node.querySelector('span'), viewport), true)
})

test('scrollable ancestors retain wheel ownership when empty and at either edge on both axes', t => {
  const { dom, viewport, node } = fixture()
  t.after(() => dom.close())
  const style = document.createElement('style')
  style.textContent = '.test-scroll { overflow-y: auto; }'
  document.head.append(style)
  for (const css of ['overflow: auto', 'overflow-x: scroll', 'overflow-y: auto', '']) {
    node.innerHTML = `<div class="${css ? '' : 'test-scroll'}" style="${css}"><p><span>滚动内容</span></p></div>`
    const scroller = node.firstElementChild!
    for (const size of [0, 500]) {
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: size })
      Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: size })
      for (const offset of [0, 400]) {
        scroller.scrollTop = offset
        scroller.scrollLeft = offset
        assert.equal(canHandleCanvasWheel(scroller.querySelector('span'), viewport), false, `${css}, size=${size}, offset=${offset}`)
      }
    }
  }
  node.innerHTML = '<div style="overflow:hidden"><span>非滚动容器</span></div>'
  assert.equal(canHandleCanvasWheel(node.querySelector('span'), viewport), true)
})

test('canvas scrolling panels declare overscroll containment, including responsive rules', () => {
  for (const file of ['design-canvas.css', 'text-whiteboard.css', 'video-color.css', 'video-subtitles.css']) {
    const css = readFileSync(new URL(`../src/features/design-canvas/${file}`, import.meta.url), 'utf8')
    let checked = 0
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      // Artifact/browser previews and the responsive session layout are not canvas overlays.
      if (!/\.(?:design-canvas|design-global|design-background|design-image|design-video|html-element-editor|audio-trim|video-|media-project|text-whiteboard)/.test(selector!)) continue
      if (!/\boverflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/.test(declarations!)) continue
      assert.match(declarations!, /\boverscroll-behavior\s*:\s*(?:contain|none)\b/, `${file}: ${selector!.trim()} 需要隔离边界滚动`)
      checked++
    }
    assert.ok(checked > 0, `${file} 应覆盖滚动容器`)
  }
})
