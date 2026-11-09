/**
 * [INPUT]: 真实统一文件面板、共享菜单、生产样式与隔离预览运行时。
 * [OUTPUT]: 验证四主题及窄面板中的目录显隐、范围切换、Git 差异与预览实例保留；普通目录隐藏 Git 范围。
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
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [1100, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(new URL('/test/unified-files-app-preview.html?theme=' + theme, server.resolvedUrls.local[0]).href)
      await page.locator('.file-panel-body iframe').waitFor()
      if (width < 600) await page.getByRole('button', { name: '展开目录树', exact: true }).click()
      const preview = page.locator('.file-panel-body iframe')
      await preview.evaluate(node => { node.dataset.retained = 'yes' })
      const toggle = page.locator('.files-tree-toggle')
      const before = await toggle.boundingBox()
      await page.getByRole('button', { name: '收起目录树', exact: true }).first().click()
      await page.locator('[data-tree-open="false"]').waitFor()
      assert.equal(await preview.getAttribute('data-retained'), 'yes')
      const after = await toggle.boundingBox()
      assert.equal(after.x, before.x)
      assert.equal(after.y, before.y)
      await page.getByRole('button', { name: '展开目录树', exact: true }).click()
      await page.getByRole('button', { name: '文件范围', exact: true }).click()
      assert.equal(await page.getByRole('menuitemradio').count(), 3)
      await page.getByRole('menuitemradio', { name: '项目未提交改动', exact: true }).click()
      await page.getByRole('treeitem', { name: 'old-draft.md', exact: true }).click()
      await page.locator('.workspace-diff').waitFor()
      assert.ok((await page.locator('.files-diff-basis').textContent()).includes('Git HEAD'))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.screenshot({ path: join(output, theme + '-' + width + '-diff.png'), fullPage: true })
      await page.goto(new URL('/test/unified-files-app-preview.html?git=false&theme=' + theme, server.resolvedUrls.local[0]).href)
      await page.locator('.file-panel-body iframe').waitFor()
      if (width < 600) await page.getByRole('button', { name: '展开目录树', exact: true }).click()
      await page.getByRole('button', { name: '文件范围', exact: true }).click()
      assert.equal(await page.getByRole('menuitemradio').count(), 2)
      await page.getByRole('menuitemradio', { name: '本次对话', exact: true }).click()
      assert.equal(await page.locator('.workspace-change-badge, .workspace-tab-count').count(), 0)
    }
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, output }))
} finally {
  await browser?.close()
  await server.close()
}
