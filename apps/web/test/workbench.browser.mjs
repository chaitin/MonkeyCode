/**
 * [INPUT]: 真实工作台组件、生产样式管线与本机 Chromium。
 * [OUTPUT]: 验证四主题、窄屏、独立开关、排序缩放和刷新恢复；额外使用真实 SessionPage 核对无工具铺满主区、顶边对齐、会话标题 28px 按钮与 16px 图标的工具入口、无会话标题的菜单与预览区及真实输入草稿保留；截图存临时目录。
 * [POS]: 手动浏览器回归：node apps/web/test/workbench.browser.mjs。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-workbench-'))
console.log(JSON.stringify({ output }))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const toggleTool = async name => {
    await page.locator('.session-page-header .workbench-tool-button').click()
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click()
    await page.locator('.session-page-header .workbench-tool-button[aria-expanded="false"]').waitFor()
  }
  const setLayout = async name => {
    await page.locator('.session-page-header .workbench-tool-button').click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
    await page.locator('.session-page-header .workbench-tool-button[aria-expanded="false"]').waitFor()
  }
  const url = theme => new URL('/test/ui-consistency-preview.html?scene=workbench&theme=' + theme, server.resolvedUrls.local[0]).href
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url(theme))
    await page.getByRole('textbox', { name: '画布草稿' }).waitFor()
    const tools = page.locator('.session-page-header .workbench-tool-buttons')
    assert.equal(await page.locator('.preview-session-sidebar .workbench-tool-buttons').count(), 0, '侧栏只负责导航')
    assert.equal(await tools.count(), 1, '当前会话标题旁只有一个工具菜单')
    assert.equal(await page.getByRole('button', { name: '收起对话', exact: true }).count(), 0)
    const chatDraft = page.getByRole('textbox', { name: '对话草稿' })
    await chatDraft.fill('始终保留这段对话草稿')
    assert.equal(await tools.locator('button').count(), 1)
    assert.ok(await tools.locator('button').evaluate(button => {
      const style = getComputedStyle(button)
      return button.textContent.trim() === '' && button.querySelectorAll('svg').length === 1 && style.width === '28px' && style.height === '28px' && style.boxShadow === 'none' && getComputedStyle(button.querySelector('svg')).width === '16px' && getComputedStyle(button.querySelector('svg')).height === '16px'
    }), theme + ': 工具入口只保留一个无文字、无箭头、无浮雕外框的图标')
    for (const name of ['浏览器', '文件', '变更']) await toggleTool(name)
    assert.equal(await page.locator('.workbench-pane:not([hidden])').count(), 4)
    const draft = page.getByRole('textbox', { name: '画布草稿' })
    await draft.fill('保留我的编辑')
    await toggleTool('画布')
    assert.equal(await page.locator('.workbench-pane:not([hidden])').count(), 3)
    await toggleTool('画布')
    assert.equal(await draft.inputValue(), '保留我的编辑')
    await setLayout('左右排列')
    await setLayout('网格排列')
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' })
    const separator = page.getByRole('separator', { name: '调整面板大小' }).first()
    const before = Number(await separator.getAttribute('aria-valuenow'))
    await separator.focus()
    await page.keyboard.press('ArrowRight')
    assert.ok(Number(await separator.getAttribute('aria-valuenow')) > before)
    const rect = await separator.boundingBox()
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 50)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width / 2 + 60, rect.y + 50, { steps: 8 })
    await page.mouse.up()
    assert.ok(Number(await separator.getAttribute('aria-valuenow')) > before + 3)
    const browserHandle = page.locator('.workbench-pane').filter({ has: page.locator('.workbench-pane-drag[aria-label^="浏览器 ·"]') }).locator('.workbench-pane-drag')
    const canvasHandle = page.locator('.workbench-pane-drag[aria-label^="画布 ·"]')
    await browserHandle.dragTo(canvasHandle)
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('monkeyai.session-ui.:workbench-preview')))
    assert.ok(saved.workbenchPanels.indexOf('browser') > 0)
    await page.screenshot({ path: join(output, theme + '.png'), fullPage: true, animations: 'disabled' })
    await page.reload()
    await page.locator('.workbench-pane:not([hidden])').first().waitFor()
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('monkeyai.session-ui.:workbench-preview')))
    assert.deepEqual(restored.workbenchPanels, saved.workbenchPanels)
    assert.deepEqual(restored.workbenchColumnSizes, saved.workbenchColumnSizes)
    for (const [width, height] of [[960, 600], [390, 844]]) {
      await page.setViewportSize({ width, height })
      await chatDraft.scrollIntoViewIfNeeded()
      assert.equal(await chatDraft.inputValue(), '对话始终保留')
      const metrics = await tools.evaluate(node => {
        const bounds = node.getBoundingClientRect()
        return [...node.querySelectorAll('button')].every(button => { const rect = button.getBoundingClientRect(); return rect.width === 28 && rect.height === 28 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= bounds.top })
      })
      assert.ok(metrics, theme + ': 窄屏工具入口可达')
      const scroller = page.locator('.workbench-grid-scroll')
      await scroller.evaluate(node => { node.scrollTop = node.scrollHeight })
      const finalPane = page.locator('.workbench-pane:not([hidden])').last()
      assert.ok((await finalPane.boundingBox()).height >= 190, theme + ': 多面板不能挤成不可用的窄条')
      await page.screenshot({ path: join(output, theme + '-' + width + '.png'), fullPage: true, animations: 'disabled' })
    }
    await page.evaluate(() => localStorage.clear())
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(new URL('/test/ui-consistency-preview.html?scene=workbench-session&theme=' + theme, server.resolvedUrls.local[0]).href)
    const chat = page.locator('.design-session-chat')
    const tools = page.locator('.session-page-header .workbench-tool-buttons')
    await tools.waitFor()
    assert.equal(await page.locator('.design-session-canvas').isVisible(), false, '无工具时不保留空白工作台')
    const side = await page.locator('.preview-session-sidebar').boundingBox()
    const chatBox = await chat.boundingBox()
    const gap = chatBox.x - (side.x + side.width)
    assert.ok(gap >= 0 && gap <= 16, '对话紧贴侧栏，只留卡片内边距，不留空白工作台')
    assert.ok(chatBox.x + chatBox.width > 1400, '无工具时对话铺满侧栏右侧的主区')
    assert.equal(await page.locator('.workbench-layout-toolbar').count(), 0)
    assert.equal(await page.getByRole('button', { name: '收起对话', exact: true }).count(), 0)
    const composer = chat.locator('textarea, [contenteditable="true"]').last()
    await composer.fill('保留真正对话输入框的草稿')
    await tools.locator('button').focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('menuitemcheckbox', { name: '浏览器', exact: true }).waitFor()
    assert.equal(await page.getByRole('menuitemcheckbox').count(), 5)
    assert.ok((await page.locator('.workbench-tools-menu').innerText()).trim().startsWith('浏览器'), '工具菜单顶部不重复显示会话标题')
    await page.screenshot({ path: join(output, 'session-' + theme + '-menu.png'), fullPage: true, animations: 'disabled' })
    await page.keyboard.press('Escape')
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' })
    await page.screenshot({ path: join(output, 'session-' + theme + '-chat.png'), fullPage: true, animations: 'disabled' })
    await toggleTool('文件')
    assert.equal(await page.locator('.design-session-canvas').isVisible(), true)
    assert.equal(await page.locator('.workbench-layout-toolbar').count(), 0, '单个工具不展示排列按钮')
    assert.equal(await tools.isVisible(), true)
    await toggleTool('变更')
    assert.equal(await page.locator('.workbench-layout-toolbar').count(), 0, '不生成独立工作台栏')
    assert.equal(await tools.locator('button').count(), 1, '排列选项与工具共用一个入口')
    assert.equal(await page.locator('.workbench').evaluate(node => node.firstElementChild?.className), 'workbench-grid-scroll', '预览工具上方不增加会话名或工具标题行')
    await setLayout('上下排列')
    assert.equal(await page.locator('.workbench').getAttribute('data-layout'), 'rows')
    await setLayout('网格排列')
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' })
    assert.ok(Math.abs((await page.locator('.workbench').boundingBox()).y - (await chat.boundingBox()).y) < 2, '工具面板与对话面板顶边对齐')
    assert.equal(await composer.inputValue(), '保留真正对话输入框的草稿')
    await page.screenshot({ path: join(output, 'session-' + theme + '-tools.png'), fullPage: true, animations: 'disabled' })
    for (const name of ['文件', '变更']) await toggleTool(name)
    assert.ok((await chat.boundingBox()).x + (await chat.boundingBox()).width > 1400, '关闭工具后对话重新铺满侧栏右侧')
    assert.equal(await composer.inputValue(), '保留真正对话输入框的草稿')
    for (const [width, height] of [[960, 600], [390, 844]]) {
      await page.setViewportSize({ width, height })
      const narrowSide = await page.locator('.preview-session-sidebar').boundingBox()
      const narrowChat = await chat.boundingBox()
      const narrowGap = narrowChat.x - (narrowSide.x + narrowSide.width)
      assert.ok(narrowGap >= 0 && narrowGap <= 16, '窄窗口也不保留空白工作台')
      assert.ok(narrowChat.x + narrowChat.width > width - 24, '窄窗口的对话铺满侧栏右侧')
      const header = chat.locator('[data-slot="page-header"]')
      assert.ok((await header.boundingBox()).y >= 0)
      assert.ok(await tools.evaluate(node => [...node.querySelectorAll('button')].every(button => { const rect = button.getBoundingClientRect(); return rect.width === 28 && rect.height === 28 && rect.left >= 0 && rect.right <= innerWidth })), '真实对话工具入口不能挤出窄窗口')
      await page.screenshot({ path: join(output, 'session-' + theme + '-' + width + '.png'), fullPage: true, animations: 'disabled' })
    }
    await page.evaluate(() => localStorage.clear())
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, output }))
} finally {
  await browser?.close()
  await server.close()
}
