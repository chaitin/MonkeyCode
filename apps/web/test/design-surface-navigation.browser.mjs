/**
 * [INPUT]: 真实主区组件、生产 CSS、隔离预览运行时与 Playwright。
 * [OUTPUT]: 验证共用页头中普通/PPT 的入口常驻、顺序固定及选中项文字常显、唯一关闭入口、原位切换与草稿保留，覆盖四主题及宽窄窗口；保留 PDF 工具栏紧凑高度检查。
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
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1006, 733, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 600 }, reducedMotion: theme === 'light' && width === 1006 ? 'no-preference' : 'reduce' })
    page.on('pageerror', error => failures.push(error.message))
    await page.addInitScript(() => localStorage.clear())
    const visit = async deck => {
      await page.goto(`${base}test/ui-consistency-preview.html?scene=design-navigation&theme=${theme}&deck=${deck}&surface=files`)
      await page.locator('.workbench-pane-header .design-surface-navigation').waitFor()
      await page.evaluate(() => document.fonts.ready)
    }
    const nav = page.locator('.design-surface-navigation:visible')
    const checkPosition = async () => {
      assert.equal(await nav.count(), 1, '主展示区只展示一份导航')
      const surface = await page.locator('.workbench-pane:visible .workbench-pane-content').boundingBox()
      const rect = await nav.boundingBox()
      assert.ok(Math.abs(rect.x - surface.x - 12) <= 1, '所有视图的导航固定在左上角同一位置')
      const header = await nav.evaluate(node => { const header = node.closest('.workbench-pane-header').getBoundingClientRect(); return { y: header.y, height: header.height } })
      assert.equal(header.height, 48)
      assert.ok(Math.abs(rect.y - header.y - 10) <= 1, '28px 导航在共用 48px 页头垂直居中')
      assert.equal(rect.height, 28)
      assert.equal(await page.locator('.workspace-collapse:visible').count(), 0)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false)
    }
    const leaveNavigation = async () => {
      await page.mouse.move(0, 0)
      await page.waitForFunction(element => {
        const label = element.querySelector('button[aria-pressed="true"] .expandable-icon-label > span')
        return label && getComputedStyle(label).opacity === '1' && label.getBoundingClientRect().width > 6
      }, await nav.elementHandle())
    }
    const switchTo = async label => {
      await nav.hover()
      const button = nav.getByRole('button', { name: label, exact: true })
      const before = await button.boundingBox()
      await button.click()
      await leaveNavigation()
      const expected = { 画布: 'canvas', 文件: 'files', 变更: 'changes', 浏览器: 'browser' }[label]
      const tools = await page.locator('.workbench-pane:visible').evaluateAll(nodes => nodes.map(node => node.dataset.tool))
      if (tools[0] !== expected) {
        await page.screenshot({ path: resolve(output, 'switch-failure.png'), fullPage: true })
        assert.fail(JSON.stringify({ theme, width, label, before, tools, output }))
      }
      await checkPosition()
    }
    for (const deck of [false, true]) {
      await visit(deck)
      await checkPosition()
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      await nav.hover()
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      assert.equal(await nav.getByRole('button', { name: '终端', exact: true }).isDisabled(), true)
      await leaveNavigation()
      await page.keyboard.press('Tab')
      assert.equal(await nav.getByRole('button').count(), deck ? 6 : 5, '键盘聚焦时全部入口仍然可达')
      await switchTo('画布')
      await page.getByRole('textbox', { name: '画布草稿' }).fill('跨视图保留的草稿')
      await switchTo('变更')
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      assert.equal(await page.locator('section[data-tool="changes"] .workbench-pane-actions > button:last-child:visible').count(), 1)
      await switchTo('画布')
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      await switchTo('浏览器')
      await page.locator('.design-browser-nav:visible').waitFor({ timeout: 5000 }).catch(async error => {
        console.error(JSON.stringify({ theme, width, deck, failures, panels: await page.locator('.workbench-pane:visible').evaluateAll(nodes => nodes.map(node => ({ tool: node.dataset.tool, text: node.textContent?.slice(0, 600) }))) }))
        throw error
      })
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      assert.equal(await page.locator('.design-browser-tabs .design-browser-globe').count(), 0, '不能重复显示旧浏览器入口')
      assert.equal(await page.locator('.design-browser-nav [aria-label="新建标签"]:visible').count(), deck ? 0 : 1, 'PPT 仍保留精简模式')
      const close = page.locator('section[data-tool="browser"] .workbench-pane-actions > button:last-child:visible')
      assert.equal(await close.count(), 1, '普通/PPT 浏览器均保留唯一关闭按钮')
      const bounds = await close.boundingBox()
      const pane = await page.locator('section[data-tool="browser"]').boundingBox()
      assert.ok(bounds.x >= pane.x && bounds.x + bounds.width <= pane.x + pane.width && bounds.y >= pane.y && bounds.y + bounds.height <= pane.y + 48, '关闭按钮位于面板右上角且不被裁切')
      await page.screenshot({ path: resolve(output, `navigation-${deck ? 'ppt' : 'ordinary'}-${theme}-${width}.png`), fullPage: true })
      await switchTo('文件')
      assert.deepEqual(await nav.getByRole('button').allTextContents(), ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端'])
      assert.equal(await nav.getByRole('button', { name: '文件', exact: true }).getAttribute('aria-pressed'), 'true')
      await switchTo('画布')
      assert.equal(await page.getByRole('textbox', { name: '画布草稿' }).inputValue(), '跨视图保留的草稿')
      await switchTo('浏览器')
      await close.click()
      assert.equal(await page.locator('.workbench-pane:visible').count(), 0, '关闭不重新打开画布或其他面板')
    }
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
  console.log(`导航浏览器验收通过：四主题 × 3 宽度 × 普通/PPT，导航/关闭入口、原位切换、草稿保留及 48px 交付工具栏；截图 ${output}`)
} finally {
  await browser.close()
  await server.close()
}
