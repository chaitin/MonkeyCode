/**
 * [INPUT]: 真实主区组件、生产 CSS、隔离预览运行时与 Playwright。
 * [OUTPUT]: 验证当前页面常驻第二位、悬浮/键盘展开、离开收起、PPT 预览及 PDF 工具栏紧凑高度。
 * [POS]: 浏览器验收；node apps/web/test/design-surface-navigation.browser.mjs，不连接真实账号或生成任务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const output = await mkdtemp(resolve(tmpdir(), 'monkeyai-navigation-'))
const executable = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executable, '未找到 Chromium，可设置 CHROME_PATH')
const server = await createServer({ root, configFile: resolve(root, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false } })
await server.listen()
const browser = await chromium.launch({ executablePath: executable, headless: true })
const failures = []
try {
  const base = server.resolvedUrls.local[0]
  for (const theme of ['light', 'dark']) for (const width of [1006, 733, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 600 }, reducedMotion: theme === 'light' && width === 1006 ? 'no-preference' : 'reduce' })
    page.on('pageerror', error => failures.push(error.message))
    const visit = async deck => {
      await page.goto(`${base}test/ui-consistency-preview.html?scene=design-navigation&theme=${theme}&deck=${deck}&surface=files`)
      await page.locator('.workspace-header .design-surface-navigation').waitFor()
      await page.evaluate(() => document.fonts.ready)
    }
    const nav = page.locator('.design-surface-navigation:visible')
    const checkPosition = async () => {
      assert.equal(await nav.count(), 1, '主展示区只展示一份导航')
      const surface = await page.locator('.design-session-canvas').boundingBox()
      const rect = await nav.boundingBox()
      assert.ok(Math.abs(rect.x - surface.x - 12) <= 1, '所有视图的导航固定在左上角同一位置')
      assert.ok(Math.abs(rect.y - surface.y - 8) <= 1)
      assert.equal(rect.height, 32)
      assert.equal(await page.locator('.workspace-collapse:visible').count(), 0)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
    }
    await visit(false)
    await checkPosition()
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件'])
    await page.screenshot({ path: resolve(output, `navigation-collapsed-${theme}-${width}.png`), fullPage: true })
    await nav.hover()
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件', '浏览器', '变更', '终端'])
    assert.equal(await nav.getByRole('button', { name: '终端', exact: true }).isDisabled(), true)
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件'])
    await page.keyboard.press('Tab')
    assert.equal(await nav.getByRole('button').count(), 5, '键盘聚焦也能发现全部入口')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '浏览器')
    await nav.getByRole('button', { name: '画布', exact: true }).click()
    await checkPosition()
    await page.getByRole('textbox', { name: '画布草稿' }).fill('跨视图保留的草稿')
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.equal(await nav.getByRole('button').count(), 2)
    await nav.getByRole('button', { name: '浏览器', exact: true }).click()
    await page.locator('.design-browser-nav').waitFor()
    await checkPosition()
    assert.equal(await page.locator('.design-browser-tabs .design-browser-globe').count(), 0, '不能重复显示旧浏览器入口')
    await nav.hover()
    await nav.getByRole('button', { name: '文件', exact: true }).click()
    await page.locator('.workspace-header .design-surface-navigation').waitFor()
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件'], '离开后当前页面常驻，不被隐藏在展开组')
    assert.equal(await nav.getByRole('button', { name: '文件', exact: true }).getAttribute('aria-pressed'), 'true')
    await nav.getByRole('button', { name: '画布', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '画布草稿' }).inputValue(), '跨视图保留的草稿')
    await nav.hover()
    await page.screenshot({ path: resolve(output, `navigation-${theme}-${width}.png`), fullPage: true, animations: 'disabled' })
    await visit(true)
    await checkPosition()
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件'])
    await nav.hover()
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '文件', '预览', '浏览器', '变更', '终端'])
    await nav.getByRole('button', { name: '画布', exact: true }).click()
    await checkPosition()
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '预览'])
    await nav.getByRole('button', { name: '预览', exact: true }).click()
    await page.locator('.workspace-header .design-surface-navigation').waitFor()
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '预览'])
    assert.equal(await nav.getByRole('button', { name: '预览', exact: true }).getAttribute('aria-pressed'), 'true')
    await nav.hover()
    await nav.getByRole('button', { name: '变更', exact: true }).click()
    await page.mouse.move(0, 0)
    await page.waitForFunction(element => getComputedStyle(element).visibility === 'hidden', await nav.locator('.design-surface-secondary').elementHandle())
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', '变更'])
    assert.equal(await nav.getByRole('button', { name: '变更', exact: true }).getAttribute('aria-pressed'), 'true')
    await page.screenshot({ path: resolve(output, `ppt-${theme}-${width}.png`), fullPage: true })
    await page.close()
  }
  const office = await browser.newPage({ viewport: { width: 1049, height: 600 } })
  const previewHtml = readFileSync(resolve(root, '../../vendor/docserver/office-preview-server/static/preview.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '')
  await office.setContent(previewHtml)
  await office.evaluate(() => { document.querySelector('#status').style.display = 'none'; document.querySelector('#pdf-viewer').style.display = 'flex' })
  assert.equal((await office.locator('#toolbar').boundingBox()).height, 48, '交付预览工具栏含上下留白总高 48px')
  assert.equal((await office.locator('#page-prev').boundingBox()).height, 28, '缩小上下留白但不缩小翻页控件')
  assert.equal((await office.locator('#zoom-in').boundingBox()).height, 28)
  await office.screenshot({ path: resolve(output, 'office-compact-toolbar.png') })
  await office.close()
  assert.deepEqual(failures, [], '页面不得出现未处理异常')
  console.log(`导航浏览器验收通过：明暗主题 × 3 宽度，当前页面常驻、悬浮/键盘展开、PPT 预览及 48px 交付工具栏；截图 ${output}`)
} finally {
  await browser.close()
  await server.close()
}
