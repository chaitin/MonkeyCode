/**
 * [INPUT]: 真实变更面板、共享菜单、生产样式与隔离预览运行时。
 * [OUTPUT]: 验证四主题及窄窗口里工具栏内切换范围、数量更新、普通目录不显示来源行或提示；覆盖真实设计导航角标，截图写临时目录。
 * [POS]: 手动浏览器回归：node apps/web/test/changes.browser.mjs；不连接真实账号。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-changes-'))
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
  async function open(theme, git, extra = '') {
    await page.goto(new URL('/test/ui-consistency-preview.html?scene=changes&theme=' + theme + '&git=' + git + extra, server.resolvedUrls.local[0]).href)
    await page.locator('.changed-file-row').first().waitFor()
  }
  async function checkToolbar() {
    assert.equal(await page.locator('.workspace-files .workspace-view-modes, .workspace-files .workspace-view-caption, .workspace-files .workspace-pane-notice').count(), 0)
    assert.ok(await page.locator('.workspace-files:visible .workspace-toolbar').evaluate(node => node.nextElementSibling.classList.contains('workspace-pane-scroll')), '工具栏下直接接文件列表')
    assert.ok(await page.locator('.workspace-toolbar:visible').evaluate(node => {
      const bounds = node.getBoundingClientRect()
      return [...node.querySelectorAll('button')].every(button => {
        const rect = button.getBoundingClientRect()
        return rect.left >= bounds.left && rect.right <= bounds.right + 1 && rect.top >= bounds.top && rect.bottom <= bounds.bottom
      })
    }), '路径和操作保持同一行且不超出面板')
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [727, 320]) {
      await page.setViewportSize({ width, height: 400 })
      await open(theme, true)
      await page.locator('.workspace-tab-count').filter({ hasText: '2' }).waitFor()
      await checkToolbar()
      const trigger = page.getByRole('button', { name: '查看范围', exact: true })
      assert.equal(await trigger.textContent(), '全部改动')
      assert.equal(await page.locator('.workspace-toolbar-actions .workspace-changes-scope').count(), 1)
      await trigger.click()
      assert.equal(await page.getByRole('menuitemradio', { name: '项目未提交的改动', exact: true }).getAttribute('aria-checked'), 'true')
      await page.screenshot({ path: join(output, theme + '-' + width + '-menu.png'), fullPage: true })
      await page.getByRole('menuitemradio', { name: '这次对话的改动', exact: true }).click()
      await page.locator('.workspace-changes-scope[aria-expanded="false"]').waitFor()
      await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' })
      assert.equal(await trigger.textContent(), '对话改动')
      assert.equal(await page.locator('.workspace-tab-count').textContent(), '1')
      assert.equal(await page.locator('.changed-file-row').count(), 1)
      await checkToolbar()
      await page.screenshot({ path: join(output, theme + '-' + width + '-conversation.png'), fullPage: true })
      await trigger.focus()
      await page.keyboard.press('ArrowDown')
      await page.getByRole('menuitemradio', { name: '项目未提交的改动', exact: true }).focus()
      await page.keyboard.press('Enter')
      await page.locator('.workspace-changes-scope[aria-expanded="false"]').waitFor()
      assert.equal(await page.locator('.workspace-tab-count').textContent(), '2')
      await page.evaluate(() => localStorage.clear())
      await open(theme, false)
      assert.equal(await page.locator('.workspace-changes-scope').count(), 0)
      assert.equal(await page.locator('.workspace-tab-count').textContent(), '1')
      await checkToolbar()
      await page.screenshot({ path: join(output, theme + '-' + width + '-folder.png'), fullPage: true })
      await page.evaluate(() => localStorage.clear())
    }
    await page.setViewportSize({ width: 727, height: 400 })
    await open(theme, true, '&layout=design')
    await page.locator('.design-surface-button .workspace-change-badge').filter({ hasText: '2' }).waitFor()
    await page.getByRole('button', { name: '查看范围', exact: true }).click()
    await page.getByRole('menuitemradio', { name: '这次对话的改动', exact: true }).click()
    await page.locator('.design-surface-button .workspace-change-badge').filter({ hasText: '1' }).waitFor()
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' })
    await checkToolbar()
    await page.locator('.session-workspace-tools').screenshot({ path: join(output, theme + '-design.png') })
    await page.evaluate(() => localStorage.clear())
    await open(theme, false, '&layout=design')
    await page.locator('.design-surface-button .workspace-change-badge').filter({ hasText: '1' }).waitFor()
    assert.equal(await page.locator('.workspace-changes-scope').count(), 0)
    await checkToolbar()
    await page.locator('.session-workspace-tools').screenshot({ path: join(output, theme + '-design-folder.png') })
    await page.evaluate(() => localStorage.clear())
  }
  await page.goto(new URL('/test/ui-consistency-preview.html?scene=changes&git=false&empty=true', server.resolvedUrls.local[0]).href)
  await page.locator('.workspace-files .file-panel-empty').waitFor()
  assert.equal(await page.locator('.workspace-changes-scope, .workspace-tab-count').count(), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, output }))
} finally {
  await browser?.close()
  await server.close()
}
