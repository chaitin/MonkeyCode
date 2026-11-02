/**
 * [INPUT]: 依赖真实资源分区、生产样式、隔离目录和本机 Chromium。
 * [OUTPUT]: 验证默认开关在原位更新，本次停留保持顺序、滚动和批次，重开后按最新默认值排序。
 * [POS]: 资源列表的浏览器回归：node apps/web/test/resource-defaults.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-resource-defaults-'))
const server = await listenViteServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const waitForSaved = (index, enabled) => page.waitForFunction(({ name, enabled }) => {
    const toggle = [...document.querySelectorAll('[role="switch"]')].find(node => node.getAttribute('aria-label') === name)
    return toggle?.getAttribute('aria-checked') === String(enabled) && toggle.getAttribute('aria-disabled') !== 'true'
  }, { name: `在新对话中默认启用 资源 ${index}`, enabled })
  for (const kind of ['skills', 'rules', 'tools']) {
    await page.goto(`http://127.0.0.1:${server.port}/test/resource-defaults-preview.html?kind=${kind}`)
    const rows = page.locator('[data-skill-row], [data-resource-row]')
    const scroller = page.locator('[data-settings-scroll]')
    await rows.nth(29).waitFor()
    assert.match(await rows.first().textContent(), /资源 94/, '进入分区时默认启用项排在前面')
    await rows.first().getByRole('switch').click()
    await waitForSaved(94, false)
    assert.match(await rows.first().textContent(), /资源 94/, '关闭默认启用也保持原位')
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight })
    await rows.nth(59).waitFor()
    const originalOrder = await rows.allTextContents()
    for (const index of [42, 43]) {
      const toggle = page.getByRole('switch', { name: `在新对话中默认启用 资源 ${index}`, exact: true })
      await toggle.scrollIntoViewIfNeeded()
      const before = await scroller.evaluate(node => node.scrollTop)
      const position = await toggle.boundingBox()
      if (index === 42) await toggle.click()
      else await toggle.press('Space')
      await waitForSaved(index, true)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const after = await scroller.evaluate(node => node.scrollTop)
      assert.ok(Math.abs(after - before) <= 1, `${kind}: 启用资源 ${index} 后页面从 ${before} 跳到 ${after}`)
      assert.equal(await rows.count(), 60, '切换默认值不能收起已加载的批次')
      assert.deepEqual(await rows.allTextContents(), originalOrder, '连续选择不改变任何已有资源的位置')
      const currentPosition = await toggle.boundingBox()
      assert.ok(position && currentPosition && Math.abs(currentPosition.y - position.y) <= 1, '开关在用户点击的位置显示已开启')
      assert.equal(await toggle.getAttribute('data-checked'), '', '开关显示已开启样式')
    }
    await page.screenshot({ path: join(output, `${kind}-selection.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '打开资源设置' }).click()
    await rows.nth(29).waitFor()
    assert.match(await rows.nth(0).textContent(), /资源 42/, '重开后按已保存的默认启用排序')
    assert.match(await rows.nth(1).textContent(), /资源 43/)
    assert.match(await rows.nth(2).textContent(), /资源 0/, '已关闭的原默认资源不再置顶')
    assert.equal(await rows.nth(0).getByRole('switch').getAttribute('aria-checked'), 'true')
  }
  assert.deepEqual(errors, [])
  console.log(`资源默认启用：原位开关、连续选择、滚动保持与重开排序检查通过。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
