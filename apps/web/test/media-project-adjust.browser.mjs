/**
 * [INPUT]: 真实调整组件、生产 CSS 与本机 Chromium，不连接账号或调用模型。
 * [OUTPUT]: 验证窄栏按钮文字、控件边界、内部滚动、菜单及对齐操作，截图写临时目录。
 * [POS]: node apps/web/test/media-project-adjust.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-media-adjust-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
console.log(`截图目录：${output}`)
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '/* 隔离验收使用本机 Arial，不下载原版字体。 */' }))
  let scenes = 0, tabsChecked = 0
  for (const theme of ['light', 'dark']) for (const [width, height] of [[280, 480], [330, 720], [380, 540]]) for (const kind of ['video', 'image', 'text', 'subtitle', 'audio']) {
    const label = `${theme}-${width}x${height}-${kind}`
    await page.setViewportSize({ width: 640, height })
    const url = new URL('/test/ui-consistency-preview.html', server.resolvedUrls.local[0])
    url.search = new URLSearchParams({ scene: 'adjust', theme, kind, width: String(width) }).toString()
    await page.goto(url.href)
    const panel = page.locator('.media-project-adjust-panel')
    await panel.waitFor()
    await page.evaluate(() => document.fonts.ready)
    const tabs = await panel.locator('[role="tab"]').evaluateAll(items => items.map(item => item.id))
    for (const tab of tabs) {
      await page.locator(`#${tab}`).click()
      const body = panel.locator('[role="tabpanel"]')
      if (tab === 'adjust-tab-effects') {
        for (const toggle of await body.locator('.media-project-effects-disclosure').all()) if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
        await body.getByRole('button', { name: '显示高级控制', exact: true }).click()
        await body.getByRole('button', { name: '编辑蒙版1形状', exact: true }).click()
      }
      if (tab === 'adjust-tab-speed') {
        await body.locator('details').evaluateAll(items => items.forEach(item => { item.open = true }))
        await body.getByRole('button', { name: /^⌄ 变速/ }).click()
      }
      if (kind === 'video' && tab === 'adjust-tab-transform') await body.getByRole('group', { name: '水平对齐', exact: true }).scrollIntoViewIfNeeded()
      await panel.screenshot({ path: join(output, `${label}-${tab}.png`) })
      const metrics = await body.evaluate(node => {
        const bounds = node.getBoundingClientRect(), errors = []
        for (const button of node.querySelectorAll('.media-project-adjust-align button,.media-project-pip-presets button,.media-project-speed-presets button')) {
          if (!button.getClientRects().length) continue
          const rect = button.getBoundingClientRect(), style = getComputedStyle(button)
          const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
          let text, wrapped = false
          while ((text = walker.nextNode())) if (text.textContent.trim()) {
            const range = document.createRange(); range.selectNodeContents(text)
            if (range.getClientRects().length > 1) wrapped = true
          }
          if (wrapped || button.scrollWidth > button.clientWidth + 1 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.height < 28 || parseFloat(style.fontSize) < 12) errors.push({ text: button.textContent.trim(), wrapped, width: rect.width, height: rect.height, scroll: button.scrollWidth, client: button.clientWidth, font: style.fontSize })
        }
        for (const label of node.querySelectorAll('span,output,summary')) if (!label.children.length && label.textContent.trim() && label.getClientRects().length && parseFloat(getComputedStyle(label).fontSize) < 12) errors.push({ text: label.textContent.trim(), font: getComputedStyle(label).fontSize })
        return { errors, overflow: node.scrollWidth > node.clientWidth + 1, scrollHeight: node.scrollHeight, height: node.clientHeight }
      })
      assert.deepEqual(metrics.errors, [], `${label}-${tab}: 按钮换行、裁切或越界`)
      assert.equal(metrics.overflow, false, `${label}-${tab}: 属性区横向溢出`)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.scrollingElement.scrollTop > 0), false, `${label}-${tab}: 不应挤出页面或滚动整个文档`)
      await body.evaluate(node => { node.scrollTop = node.scrollHeight })
      const last = body.locator('.media-project-adjust-section').last()
      if (await last.count()) {
        const bottom = await last.boundingBox(), area = await body.boundingBox()
        assert.ok(bottom && area && bottom.y + bottom.height <= area.y + area.height + 1, `${label}-${tab}: 最后一组控件不可达`)
      }
      tabsChecked++
    }
    if (kind === 'video' || kind === 'image') {
      await page.locator('#adjust-tab-transform').click()
      await panel.getByRole('button', { name: '右对齐', exact: true }).click()
      let value = JSON.parse(await page.locator('[data-adjust-value]').textContent())
      assert.ok(value.transform.x >= .5, `${label}: 对齐操作失效`)
      await panel.getByRole('button', { name: '画布居中', exact: true }).click()
      value = JSON.parse(await page.locator('[data-adjust-value]').textContent())
      assert.equal(value.transform.x, .5); assert.equal(value.transform.y, .5)
      const trigger = panel.locator('[aria-label="混合模式"]')
      await trigger.click()
      const menu = page.locator('.media-project-adjust-select-menu')
      await menu.waitFor()
      const bounds = await menu.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 641 && bounds.y + bounds.height <= height + 1, `${label}: 下拉菜单越界`)
      await page.keyboard.press('Escape')
    }
    scenes++
  }
  assert.deepEqual(errors, [], '真实组件运行异常')
  console.log(`通过 ${scenes} 组类型/主题/侧栏尺寸场景，${tabsChecked} 个属性页签；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
