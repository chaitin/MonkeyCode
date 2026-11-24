/**
 * [INPUT]: 依赖真实设置、账号恢复通知与本机 Chromium，数据来自 session-controls 预览。
 * [OUTPUT]: 验证窄屏设置避让通知、多条长提醒滚动、设备切换和通知关闭后的空间回收。
 * [POS]: Web 布局回归。以 WEB_PREVIEW_URL 指定本地 Vite 地址后运行本文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

const url = new URL('/test/session-controls-preview.html?scene=home&settings=account&account-recovery', process.env.WEB_PREVIEW_URL)
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
const browser = await chromium.launch({ executablePath })
try {
  for (const [width, height] of [[320, 568], [390, 844], [620, 760], [960, 600]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    await page.goto(url.href)
    const settings = page.getByRole('dialog', { name: '设置' })
    const devices = settings.locator('[data-section="devices"]')
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: '暂时无法连接账号服务' })
    await devices.waitFor()
    await page.evaluate(() => document.fonts.ready)
    const before = await settings.boundingBox()
    await page.evaluate(() => window.dispatchEvent(new Event('preview:account-offline')))
    await toast.getByRole('button', { name: '重试连接' }).waitFor()
    if (width < 640) {
      await page.waitForFunction(() => {
        const toast = document.querySelector('[data-sonner-toast]').getBoundingClientRect()
        const dialog = document.querySelector('.settings-dialog').getBoundingClientRect()
        return Math.abs(toast.top - 64) < 1 && toast.bottom <= dialog.top && toast.left >= 0 && toast.right <= innerWidth
      })
    } else {
      assert.equal((await toast.boundingBox()).y, 64)
      assert.equal((await settings.boundingBox()).y, before.y)
    }
    if (width === 320) {
      await page.evaluate(async () => {
        const { notifyError } = await import('/src/shared/notify-error.ts')
        for (const title of ['连接超时', '刷新失败']) {
          notifyError('服务器响应缓慢，请稍后再次尝试。'.repeat(18), title)
        }
      })
      await page.waitForFunction(() => {
        const region = document.querySelector('.app-notifications')
        const dialog = document.querySelector('.settings-dialog')
        return region.scrollHeight > region.clientHeight && region.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().top
      })
    }
    await devices.click()
    await settings.locator('[data-section="devices"][aria-current="page"]').waitFor()
    if (width === 320) {
      await toast.getByRole('button', { name: '重试连接' }).click()
      for (const title of ['连接超时', '刷新失败']) {
        await page.locator('[data-sonner-toast]').filter({ hasText: title }).locator('[data-close-button]').click()
      }
    } else {
      await toast.locator('[data-close-button]').click()
    }
    await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'))
    await page.waitForFunction(top => Math.abs(document.querySelector('.settings-dialog').getBoundingClientRect().top - top) < 1, before.y)
    console.log(`通过 ${width} × ${height} 的通知与设置导航回归`)
    await page.close()
  }
} finally {
  await browser.close()
}
