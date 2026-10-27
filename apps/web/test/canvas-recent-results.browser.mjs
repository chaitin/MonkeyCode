/**
 * [INPUT]: 真实新增结果提示组件、生产 CSS 与本机 Chromium。
 * [OUTPUT]: 验证长标题、多位计数和窄画布下提示文字不被挤成竖排，按钮不溢出或互相遮挡。
 * [POS]: 手动浏览器回归：node apps/web/test/canvas-recent-results.browser.mjs；截图输出至临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const executablePath = existsSync(chromium.executablePath()) ? chromium.executablePath() : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
assert.ok(existsSync(executablePath), '没有可用的本机 Chromium')
const browser = await chromium.launch({ executablePath, headless: true })
const dom = createMarkdownDom(), { createRoot } = require('react-dom/client')
const loader = createSourceLoader({})
const { CanvasRecentResults } = loader.load(loader.source('features/design-canvas/CanvasRecentResults.tsx'))
const container = document.createElement('div'); document.body.append(container)
const root = createRoot(container), output = mkdtempSync(join(tmpdir(), 'monkeyai-recent-results-'))
const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
const props = { document: { id: 'canvas', nodes: [], schemaVersion: 1, title: '画布', createdAt: 1, updatedAt: 1 }, offset: { x: 0, y: 0 }, scale: .56, size: { width: 600, height: 700 }, onLocate() {} }
try {
  await React.act(async () => root.render(React.createElement(CanvasRecentResults, props)))
  props.document = { ...props.document, nodes: Array.from({ length: 123 }, (_, i) => ({ id: String(i), type: 'image', title: '今天开始制作一个很长很长的分镜故事标题', source: 'assets/result.png', x: 5000, y: 100, width: 300, height: 220, zIndex: i })) }
  await React.act(async () => root.render(React.createElement(CanvasRecentResults, props)))
  assert.ok(container.querySelector('[role="status"]'))
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  for (const dark of [false, true]) {
    for (const width of [900, 600, 400, 320, 240]) {
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}
:root{--border:${dark ? '#444' : '#ddd'};--card:${dark ? '#222' : '#fff'};--foreground:${dark ? '#eee' : '#222'};--muted:${dark ? '#333' : '#eee'};--primary-text:var(--foreground)}*{box-sizing:border-box}body{margin:0;font-family:Arial,'PingFang SC',sans-serif}button{border:0;font:inherit}#canvas{position:relative;width:${width}px;height:700px}</style><div id="canvas">${container.innerHTML}</div>`)
      const layout = await page.locator('[role="status"]').evaluate(node => {
        const box = node.getBoundingClientRect(), parent = node.parentElement.getBoundingClientRect()
        const label = node.querySelector('span'), range = document.createRange()
        range.selectNodeContents(label)
        const buttons = [...node.querySelectorAll('button')].map(button => {
          const rect = button.getBoundingClientRect()
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, visible: button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)), truncated: button.scrollWidth > button.clientWidth }
        })
        return { left: box.left, right: box.right, center: box.left + box.width / 2, parentCenter: parent.width / 2, labelLines: range.getClientRects().length, buttons }
      })
      const name = `${dark ? 'dark' : 'light'}-${width}`
      await page.screenshot({ path: join(output, `${name}.png`) })
      assert.ok(layout.labelLines <= (width < 320 ? 2 : 1), `${name}: 提示文字被挤成竖排 ${JSON.stringify(layout)}`)
      assert.ok(layout.left >= 15 && layout.right <= width - 15, `${name}: 提示条超出画布边界`)
      assert.ok(Math.abs(layout.center - layout.parentCenter) < 1, `${name}: 提示条未居中`)
      for (const button of layout.buttons) {
        assert.equal(button.visible, true, `${name}: 按钮被遮挡`)
        assert.ok(button.left >= layout.left && button.right <= layout.right, `${name}: 按钮溢出提示条`)
      }
      const [locate, close] = layout.buttons
      assert.ok(locate.right <= close.left || locate.bottom <= close.top, `${name}: 两个按钮重叠`)
      assert.equal(locate.truncated, true, `${name}: 长标题未截断`)
      console.log(name, JSON.stringify(layout))
    }
  }
  console.log('截图目录：' + output)
} finally {
  await browser.close()
  await React.act(async () => root.unmount())
  dom.close()
}
