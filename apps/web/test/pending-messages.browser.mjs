/**
 * [INPUT]: 真实会话预览、队列组件与生产样式，隔离运行时和 Chromium。
 * [OUTPUT]: 验证四种主题及宽窄窗口的滚动条靠边、按钮避让、末尾可达与折叠；截图写临时目录。
 * [POS]: node apps/web/test/pending-messages.browser.mjs，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-pending-messages-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 960 } })
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=session&background&theme=${theme}`)
    await page.locator('.pending-item').first().waitFor()
    await page.waitForFunction(theme => {
      const root = document.documentElement
      return theme === 'light' || theme === 'dark'
        ? !root.dataset.theme && root.classList.contains('dark') === (theme === 'dark')
        : root.dataset.theme === theme
    }, theme)
    // 只扩充布局样本，不伪造队列操作或触发真实发送。
    await page.locator('.pending-list').evaluate(list => {
      for (let i = 0; i < 6; i++) list.append(list.firstElementChild.cloneNode(true))
    })
    const layout = await page.locator('.pending-list').evaluate(list => {
      const section = list.closest('.pending-messages').getBoundingClientRect()
      const bounds = list.getBoundingClientRect()
      const actions = list.querySelector('.pending-actions').getBoundingClientRect()
      return { rightGap: section.right - bounds.right, actionGap: bounds.right - actions.right, overflowing: list.scrollHeight > list.clientHeight, horizontalOverflow: list.scrollWidth > list.clientWidth }
    })
    assert.ok(layout.overflowing, '长队列必须出现内部滚动')
    assert.ok(Math.abs(layout.rightGap) < 1, '滚动容器必须贴齐队列右边缘')
    assert.ok(layout.actionGap >= 10, '操作按钮必须避让滚动条')
    assert.equal(layout.horizontalOverflow, false, '队列不能产生横向滚动')
    await page.locator('.pending-list').evaluate(list => { list.scrollTop = list.scrollHeight })
    assert.ok(await page.locator('.pending-list').evaluate(list => list.scrollTop > 0), '队列末尾可滚动到达')
    await page.screenshot({ path: join(output, `${theme}-${width}.png`) })
    await page.locator('.pending-title').click()
    assert.equal(await page.locator('.pending-list').count(), 0, '折叠后不保留滚动列表')
    await page.locator('.pending-title').click()
    assert.equal(await page.locator('.pending-item').count(), 2, '展开恢复原队列')
    await page.close()
  }
  console.log(`队列滚动回归通过：8 个场景；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
