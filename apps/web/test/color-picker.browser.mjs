/**
 * [INPUT]: 真实调色盘和业务入口、生产 CSS、本机 Chromium 与隔离夹具。
 * [OUTPUT]: 验证完整动效/拖动事务、透明度与通道、画布/标注/字幕/水印及媒体撤销，截图写临时目录。
 * [POS]: node apps/web/test/color-picker.browser.mjs；不连接真实账号或修改工作区。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-color-picker-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
let browser, page
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath)
  browser = await chromium.launch({ executablePath, headless: true })
  page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion: 'no-preference' })
  const errors = [], external = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.endsWith('/fonts/fonts.css')) return route.fulfill({ contentType: 'text/css', body: '/* 字体验收替身，不下载原版字体。 */' })
    if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
    return route.continue()
  })
  const result = () => page.locator('[data-result]').textContent().then(JSON.parse)
  const popup = () => page.locator('.color-field-panel:not([inert])')
  const hex = () => popup().getByRole('textbox', { name: '十六进制色号', exact: true })
  const settle = async () => {
    await page.waitForFunction(() => {
      const panel = document.querySelector('.color-field-panel:not([inert])')
      const area = panel?.querySelector('[aria-roledescription="2D slider"]')?.closest('.touch-none')
      if (!area) return false
      const box = area.getBoundingClientRect(), outer = panel.getBoundingClientRect()
      return Math.abs(box.width - outer.width + 24) < 1 && box.top >= outer.top && box.bottom <= outer.bottom && Math.abs(box.height - 160) < 1
    })
    const box = await popup().boundingBox(), viewport = page.viewportSize()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, '调色盘必须避让窗口边缘')
  }
  const close = async trigger => {
    await hex().press('Escape')
    await page.waitForFunction(label => document.querySelector(`[data-color-picker-trigger][aria-label="${label}"]`)?.getAttribute('aria-expanded') === 'false', await trigger.getAttribute('aria-label'))
  }
  for (const theme of process.argv.includes('--media-only') ? [] : ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const scene of ['picker', 'canvas', 'markup', 'subtitle', 'watermark']) {
      await page.setViewportSize({ width: (theme === 'dark' || theme === 'century-blue') && scene !== 'markup' ? 390 : 1100, height: 900 })
      await page.goto(`${server.resolvedUrls.local[0]}test/color-picker-preview.html?scene=${scene}&theme=${theme}`)
      if (scene === 'canvas') await page.getByRole('button', { name: '其他颜色', exact: true }).click()
      const trigger = page.locator('[data-color-picker-trigger]')
      await trigger.click(); await hex().waitFor(); await settle()
      const value = scene === 'picker' ? '12345681' : '123456'
      await hex().fill(value); await hex().press('Enter')
      assert.equal(await hex().inputValue(), value.toUpperCase())
      const state = await result()
      if (scene === 'canvas') assert.equal(state.appearance.color, '#123456')
      if (scene === 'markup') {
        assert.equal(state.color, '#123456'); assert.equal(state.saved, '#123456'); assert.deepEqual(state.events, ['preview', 'commit'])
        const layout = await popup().evaluate(panel => {
          const area = panel.querySelector('.color-picker-area').getBoundingClientRect()
          const hex = panel.querySelector('input[type="text"]').getBoundingClientRect()
          const presets = [...panel.querySelectorAll('[data-color-picker-preset]')].map(item => item.getBoundingClientRect())
          const box = panel.getBoundingClientRect()
          return { width: box.width, area: area.width, hex: hex.width, presets: presets.length, clipped: presets.some(item => item.left < box.left - 1 || item.right > box.right + 1) }
        })
        assert.ok(layout.width >= 280, '标注调色盘必须保持完整宽度')
        assert.ok(layout.area >= layout.width - 28, '色域必须铺满面板')
        assert.ok(layout.hex >= 80, '色号不能被挤没')
        assert.equal(layout.presets, 8)
        assert.equal(layout.clipped, false, '常用色不能被面板裁切')
        assert.equal(await trigger.evaluate(node => [...node.querySelectorAll('span')].some(span => getComputedStyle(span).backgroundColor === 'rgb(18, 52, 86)')), true, '工具栏色点打开后仍要留在按钮上')
      }
      if (scene === 'subtitle') assert.equal(state.subtitles[0].color, '#123456')
      if (scene === 'watermark') { assert.equal(state.watermark.color, '#123456'); assert.equal(state.watermark.opacity, .72); assert.equal(state.saved, undefined) }
      if (scene === 'picker') {
        const format = popup().getByRole('button', { name: '切换颜色格式', exact: true })
        await format.click()
        await popup().getByRole('textbox', { name: '红色通道', exact: true }).fill('100')
        await format.click()
        assert.equal((await result()).color, '#64345681', '切换 RGB/HSL 不丢 alpha 精度')
        assert.equal(await popup().getByRole('textbox', { name: '亮度', exact: true }).count(), 1)
        await format.click()
        const alpha = popup().getByRole('slider', { name: '不透明度', exact: true })
        await alpha.focus(); await alpha.press('Home')
        assert.equal((await result()).color, '#64345600')
        await alpha.press('End')
        assert.equal((await result()).color, '#643456')
        const before = (await result()).events.length
        const area = popup().locator('.touch-none').first(), box = await area.boundingBox()
        await page.mouse.move(box.x + box.width * .2, box.y + box.height * .3)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width * .7, box.y + box.height * .5, { steps: 8 })
        assert.equal(await area.locator('.size-10').count(), 1, '原版弹簧取色放大镜仍然存在')
        assert.deepEqual((await result()).events.slice(before), ['begin'], '拖动时只预览，不提前提交')
        await page.screenshot({ path: join(output, `${theme}-loupe.png`), animations: 'disabled' })
        await page.mouse.up()
        assert.deepEqual((await result()).events.slice(before), ['begin', 'commit', 'end'], '整次拖动只生成一次提交')
      }
      await page.screenshot({ path: join(output, `${theme}-${scene}.png`), animations: 'disabled' })
      await close(trigger)
      assert.equal((await result()).closed, false, 'Escape 不连带关闭外层面板')
      if (scene === 'watermark') {
        const geometry = await page.locator('.video-watermark-color').evaluate(row => {
          const color = row.querySelector('[data-color-picker-trigger]').getBoundingClientRect()
          const opacity = row.querySelector('.video-watermark-opacity').getBoundingClientRect()
          const label = row.querySelector('[data-color-picker-trigger] > span:last-child')
          return { overlap: color.right > opacity.left + 1, colorWidth: color.width, textFits: label.scrollWidth <= color.width - 36 }
        })
        assert.equal(geometry.overlap, false, '颜色入口和独立透明度不能重叠')
        assert.ok(geometry.colorWidth >= 120 && geometry.textFits, '水印色号完整可见')
        await page.locator('.video-watermark-dialog footer .is-primary').click()
        assert.equal((await result()).saved.color, '#123456', '水印仍由应用按钮保存')
      }
    }
  }
  // 实际媒体工程：连续 HEX 预览归到一个撤销步骤，背景与阴影在各自浮层保留透明度。
  await page.setViewportSize({ width: 1280, height: 960 })
  await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=media`)
  await page.getByRole('button', { name: '选择片段 用户作品的字体和颜色保持独立', exact: true }).click()
  await page.getByRole('tab', { name: '样式', exact: true }).click()
  const textTrigger = page.locator('[data-color-picker-trigger][aria-label="文字颜色"]')
  await textTrigger.click(); await hex().waitFor(); await settle()
  await hex().fill('123456'); await hex().fill('abcdef'); await hex().press('Enter'); await close(textTrigger)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await textTrigger.click(); await hex().waitFor()
  assert.equal(await hex().inputValue(), 'FFFFFF', '一次撤销恢复拖动/连续输入前的颜色')
  await close(textTrigger)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await textTrigger.click(); await hex().waitFor()
  assert.equal(await hex().inputValue(), 'ABCDEF')
  await close(textTrigger)
  for (const label of ['背景颜色', '阴影颜色']) {
    const trigger = page.locator(`[data-color-picker-trigger][aria-label="${label}"]`)
    await trigger.click(); await hex().waitFor()
    await page.screenshot({ path: join(output, `media-${label}.png`) })
    await settle()
    await hex().fill('12345681'); await hex().press('Enter')
    await popup().getByRole('slider', { name: '色相', exact: true }).press('ArrowRight')
    assert.equal((await hex().inputValue()).slice(-2), '81', '调整色相保留原 alpha 字节')
    await close(trigger)
  }
  await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=adjust&kind=video&theme=dark&width=280`)
  await page.getByRole('tab', { name: '效果', exact: true }).click()
  const chroma = page.locator('[data-color-picker-trigger][aria-label="色键颜色"]')
  if (!await chroma.isVisible()) await page.getByRole('button', { name: /色键/ }).first().click()
  await chroma.click(); await hex().waitFor(); await settle()
  await hex().fill('1234ab'); await hex().press('Enter')
  assert.equal(JSON.parse(await page.locator('[data-adjust-value]').textContent()).chromaKey.keyColor.r, 18 / 255)
  assert.deepEqual(errors, [], '没有页面异常')
  assert.deepEqual(external, [], '不访问外部网络')
  console.log(`完整调色盘浏览器验收通过，截图：${output}`)
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  if (page) console.error(await page.locator('.color-field-panel').evaluateAll(panels => panels.map(panel => {
    const area = panel.querySelector('[aria-roledescription="2D slider"]')?.closest('.touch-none')
    return { panel: panel.getBoundingClientRect().toJSON(), area: area?.getBoundingClientRect().toJSON(), available: getComputedStyle(panel).getPropertyValue('--available-height'), inert: panel.inert }
  })).catch(() => []))
  console.error(`失败证据目录：${output}`)
  throw error
} finally { await browser?.close(); await server.close() }
