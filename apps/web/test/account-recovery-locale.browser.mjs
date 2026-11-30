/**
 * [INPUT]: 依赖桌面账号恢复预览、真实设备工作台、十种随包语言和指定版本的 Electron。
 * [OUTPUT]: 在窄窗口切换十语，验证命名设备、通知和按钮的可见区域、书写方向与实际点击。
 * [POS]: 桌面账号恢复布局回归。WEB_PREVIEW_URL 指向对应构建的预览服务，--electron22 加载兼容宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { terminalBrowserHost } from './helpers/terminal-browser-host.mjs'

const legacy = process.argv.includes('--electron22')
const load = createRequire(new URL(legacy ? '../../desktop-win7/package.json' : '../../desktop/package.json', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-recovery-window-'))
const url = new URL('/test/session-controls-preview.html?scene=home&settings=models&devices&device=win&account-recovery&resource-locale', process.env.WEB_PREVIEW_URL)
const device = 'Studio 7 · القاهرة'
url.searchParams.set('device-name', device)
let browser
try {
  browser = await terminalBrowserHost(directory, load('electron'), legacy)
  const context = await browser.newContext({ viewport: { width: 390, height: 680 } })
  const page = await context.newPage()
  await page.goto(url.href)
  await page.getByRole('dialog').waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('preview:account-expired')))
  const notice = page.locator('[data-sonner-toast]')
  await notice.getByText(device, { exact: false }).first().waitFor()
  const original = await notice.elementHandle()
  const titles = new Set()
  for (const { value } of DESKTOP_LOCALES) {
    await page.evaluate(value => window.resourceLocalePreview.setLocale(value), value)
    await page.waitForFunction(value => document.documentElement.lang === value &&
      document.querySelector('[data-sonner-toaster]')?.dir === (value === 'ar' ? 'rtl' : 'ltr'), value)
    await notice.locator('[data-action]').click({ trial: true })
    await notice.locator('[data-close-button]').click({ trial: true })
    const current = await notice.evaluate((node, original) => {
      const title = node.querySelector('[data-title]')
      const action = node.querySelector('[data-action]')
      const close = node.querySelector('[data-close-button]')
      const card = node.getBoundingClientRect()
      const actionable = element => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return element.contains(hit) && box.width > 0 && box.left >= card.left && box.right <= card.right
      }
      const rtl = getComputedStyle(node).direction === 'rtl'
      const closeBox = close.getBoundingClientRect()
      return {
        same: node === original, title: title.textContent,
        within: card.left >= 0 && card.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1,
        closeAtEnd: (rtl ? closeBox.left - card.left : card.right - closeBox.right) < 12,
        hit: actionable(action) && actionable(close),
      }
    }, original)
    assert.ok(current.same && current.within && current.closeAtEnd && current.hit, value + ' ' + JSON.stringify(current))
    assert.ok(current.title.includes('\u2068' + device + '\u2069'), value)
    titles.add(current.title)
  }
  assert.equal(titles.size, DESKTOP_LOCALES.length)
  await notice.locator('[data-action]').click()
  await notice.waitFor({ state: 'detached' })
  console.log('通过十语远程账号恢复、窄窗按钮命中和重试，Chromium ' + await browser.version())
} finally {
  await browser?.close()
  rmSync(directory, { recursive: true, force: true })
}
