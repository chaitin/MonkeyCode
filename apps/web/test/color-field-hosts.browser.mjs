/**
 * [INPUT]: 真实设置、媒体工程、窄调整栏、生产 CSS 与本机 Chromium。
 * [OUTPUT]: 检查其余选色入口没有被挤窄、裁切、丢掉透明度或产生内部横向滚动。
 * [POS]: node apps/web/test/color-field-hosts.browser.mjs；不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-color-hosts-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath)
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' })
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const measure = async name => {
    const layout = await page.locator('.color-field-panel:not([inert])').evaluate(panel => {
      const area = panel.querySelector('.color-picker-area')?.getBoundingClientRect()
      const hex = panel.querySelector('input[inputmode="text"]')?.getBoundingClientRect()
      const alpha = panel.querySelector('[role="slider"][aria-label="不透明度"]')?.closest('.touch-none')?.getBoundingClientRect()
      const presets = [...panel.querySelectorAll('[data-color-picker-preset]')].map(item => item.getBoundingClientRect())
      const box = panel.getBoundingClientRect()
      const view = { width: innerWidth, height: innerHeight }
      return {
        width: box.width, clientWidth: panel.clientWidth, scrollWidth: panel.scrollWidth,
        area: area?.width ?? 0, hex: hex?.width ?? 0, alpha: alpha ? alpha.width : null,
        presets: presets.length,
        clipped: presets.some(item => item.left < box.left - 1 || item.right > box.right + 1 || item.bottom > box.bottom + 1),
        offscreen: box.left < -1 || box.top < -1 || box.right > view.width + 1 || box.bottom > view.height + 1,
      }
    })
    assert.ok(layout.width >= 280 && layout.area >= layout.width - 28 && layout.hex >= 80 && layout.presets === 8 && !layout.clipped && !layout.offscreen, `${name}被挤坏：${JSON.stringify(layout)}`)
    assert.ok(layout.scrollWidth <= layout.clientWidth, `${name}不应出现内部横向滚动：${JSON.stringify(layout)}`)
    return layout
  }
  const open = async label => {
    const trigger = page.locator(`[data-color-picker-trigger][aria-label="${label}"]`)
    await trigger.click()
    await page.locator('.color-field-panel:not([inert])').waitFor()
    await page.waitForFunction(current => {
      const panel = [...document.querySelectorAll('.color-field-panel')].find(item => !item.inert && item.getAttribute('aria-label') === current)
      const area = panel?.querySelector('.color-picker-area')
      if (!area) return false
      const box = area.getBoundingClientRect(), outer = panel.getBoundingClientRect()
      return Math.abs(box.width - outer.width + 24) < 1 && Math.abs(box.height - 160) < 1
    }, label)
    return trigger
  }

  await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=session&sidebar&theme=dark&lang=zh`)
  await page.locator('.conversation-composer').waitFor()
  await page.keyboard.press('Meta+,')
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByText('自定义', { exact: true }).click()
  await open('选择自定义主题色')
  await measure('设置主题色')
  await page.screenshot({ path: join(output, 'settings.png'), animations: 'disabled' })

  await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=media&theme=dark`)
  await page.getByRole('button', { name: '选择片段 用户作品的字体和颜色保持独立', exact: true }).click()
  await page.getByRole('tab', { name: '样式', exact: true }).click()
  for (const label of ['文字颜色', '描边颜色', '背景颜色', '阴影颜色']) {
    await open(label)
    const layout = await measure(label)
    if (label === '背景颜色' || label === '阴影颜色') assert.ok(layout.alpha >= 120, `${label}必须保留透明度滑杆`)
    await page.screenshot({ path: join(output, `media-${label}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
  }

  await page.setViewportSize({ width: 640, height: 520 })
  await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=adjust&kind=video&theme=textured-gray&width=280`)
  await page.getByRole('tab', { name: '效果', exact: true }).click()
  const chroma = page.locator('[data-color-picker-trigger][aria-label="色键颜色"]')
  if (!await chroma.isVisible()) await page.getByRole('button', { name: /色键/ }).first().click()
  await open('色键颜色')
  await measure('窄栏色键')
  await page.screenshot({ path: join(output, 'chroma-280.png'), animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log(`其余选色入口验收通过，截图：${output}`)
} catch (error) {
  console.error(`失败证据目录：${output}`)
  throw error
} finally { await browser?.close(); await server.close() }
