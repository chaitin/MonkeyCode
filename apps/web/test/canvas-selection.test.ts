import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
const files = ['design-canvas.css', 'canvas-groups.css', 'text-whiteboard.css', 'video-subtitles.css']
const sources = files.map(file => readFileSync(new URL(`../src/features/design-canvas/${file}`, import.meta.url), 'utf8'))
sources.push(readFileSync(new URL('../src/shared/ui/video-playback.css', import.meta.url), 'utf8'))

function fixture(reverse = false) {
  const dom = new JSDOM('<style></style><div class="design-canvas-world"><div id="node"></div></div>')
  const sheetElement = dom.window.document.querySelector('style')!
  sheetElement.textContent = (reverse ? [...sources].reverse() : sources).join('\n')
  const sheet = sheetElement.sheet!
  const rules = [...sheet.cssRules] as Array<{ selectorText?: string; style?: CSSStyleDeclaration }>
  // JSDOM 的选择器引擎无法匹配 :fullscreen；保留原始规则供断言，全屏行为由真实浏览器测试覆盖。
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i]!.selectorText?.includes(':fullscreen')) sheet.deleteRule(i)
  const node = dom.window.document.getElementById('node')!
  return { dom, node, rules, style: () => dom.window.getComputedStyle(node) }
}

for (const reverse of [false, true]) test(`all canvas container selections share a fractional ring without type shadows replacing it (${reverse ? 'reversed' : 'normal'} CSS order)`, () => {
  const f = fixture(reverse)
  try {
    for (const kind of ['is-image', 'is-video', 'is-audio', 'is-text', 'is-group', 'is-media-project', '', 'is-slide', 'is-pass-through']) {
      for (const state of ['is-selected', 'is-node-editing', 'is-selected is-locked', 'is-selected is-html-editing']) {
        f.node.className = `design-canvas-node ${kind} ${state}`
        const style = f.style()
        assert.equal(style.getPropertyValue('--canvas-node-ring'), '0 0 0 var(--selection-outline-width, 1px) #111', `${kind} ${state}`)
        assert.equal(style.getPropertyValue('--canvas-node-border-color'), 'transparent', `${kind} ${state}`)
        assert.equal(style.outline, 'none')
        assert.match(style.boxShadow, /var\(--canvas-node-ring,/)
        assert.match(style.boxShadow, /var\(--canvas-node-shadow,/)
        assert.equal(style.borderTopColor, 'rgba(0, 0, 0, 0)')
      }
    }
  } finally { f.dom.window.close() }
})

test('special canvas states replace the shared ring rather than adding a rounded outline', () => {
  const f = fixture()
  try {
    for (const [kind, state, width, color] of [
      ['is-video', 'is-watermark-editing', 'calc(var(--selection-outline-width, 1px) * 1.5)', 'var(--foreground)'],
      ['is-group', 'is-group-drop-target', 'calc(var(--selection-outline-width, 1px) * 2)', 'var(--ring)'],
      ['is-media-project', 'is-media-project-drop-target', 'var(--selection-dash-width,1.5px)', 'var(--primary)'],
      ['is-video', 'is-sequence-drop-target', 'var(--selection-dash-width,1.5px)', 'var(--primary)'],
      ['is-video', 'is-sequence-drop-rejected', 'var(--selection-dash-width,1.5px)', '#ef4444'],
    ]) {
      for (const selected of ['', 'is-selected']) {
        f.node.className = `design-canvas-node ${kind} ${selected} ${state}`
        const style = f.style()
        assert.equal(style.getPropertyValue('--canvas-node-ring'), `0 0 0 ${width} ${color}`, `${state} ${selected}`)
        assert.equal(style.getPropertyValue('--canvas-node-border-color'), 'transparent')
        assert.match(style.boxShadow, /var\(--canvas-node-ring,/)
        assert.ok(!style.outline || style.outline === 'none')
      }
    }
  } finally { f.dom.window.close() }
})

test('empty-container dashes and inner editing guides avoid zoom-rounded borders', () => {
  const f = fixture()
  try {
    for (const className of ['design-canvas-image-placeholder', 'design-canvas-video-placeholder']) {
      f.node.className = 'design-canvas-node is-video is-empty'
      f.node.innerHTML = `<div class="${className}"></div>`
      const child = f.node.firstElementChild!
      const style = f.dom.window.getComputedStyle(child)
      assert.ok(!style.borderTopWidth || style.borderTopWidth === '0px', className)
    }
    const rules = f.rules
    const dashes = rules.find(rule => rule.selectorText?.includes('.design-canvas-image-placeholder::after'))!.style!
    assert.equal(dashes.getPropertyValue('pointer-events'), 'none')
    assert.match(dashes.getPropertyValue('background'), /var\(--selection-dash-width, 1.5px\)/)
    for (const className of ['design-canvas-marquee', 'design-crop-selection', 'design-canvas-resize', 'design-canvas-rotate', 'video-subtitle-hit is-selected', 'video-subtitle-inline']) {
      f.node.className = className
      const style = f.style()
      assert.ok(!style.borderTopWidth || style.borderTopWidth === '0px', className)
      assert.ok(!style.outline || style.outline === 'none', className)
      assert.match(style.boxShadow, /var\(--(?:selection-outline|control-border)-width,\s*1px\)/, className)
    }
    for (const selector of ['.design-grid-line.is-column::after', '.design-grid-line.is-row::after']) {
      const style = rules.find(rule => rule.selectorText === selector)!.style!
      assert.match(style.getPropertyValue(selector.includes('column') ? 'width' : 'height'), /var\(--selection-outline-width, 1px\) \* 2/)
    }
    for (const selector of ['.design-pen-path', '.design-pen-anchor', '.design-pen-handle', '.design-pen-handle-line', '.design-canvas-erase-draft .design-canvas-erase-cursor']) {
      const style = rules.find(rule => rule.selectorText === selector)!.style!
      assert.equal(style.getPropertyValue('vector-effect'), 'non-scaling-stroke')
      assert.match(style.getPropertyValue('stroke-width'), /var\(--selection-outline-width, 1px\)/, selector)
    }
    const thirds = rules.find(rule => rule.selectorText === '.design-crop-thirds')!.style!
    assert.match(thirds.getPropertyValue('background-image'), /calc\(33\.333% \+ var\(--selection-outline-width, 1px\)\)/)
    const fullscreen = rules.find(rule => rule.selectorText?.includes('.design-video-picture:fullscreen'))!.style!
    assert.equal(fullscreen.getPropertyValue('--selection-outline-width'), '1px')
    assert.equal(fullscreen.getPropertyValue('--control-border-width'), '1px')
    const playbackFocus = rules.find(rule => rule.selectorText?.includes('.video-playback-controls button:focus-visible'))!.style!
    assert.equal(playbackFocus.getPropertyValue('outline'), 'none')
    assert.match(playbackFocus.getPropertyValue('box-shadow'), /var\(--control-border-width,1px\) \* 2/)
  } finally { f.dom.window.close() }
})
