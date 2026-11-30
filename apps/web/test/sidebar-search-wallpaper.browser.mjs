/**
 * [INPUT]: 真实侧栏、搜索弹窗、四种主题与隔离壁纸偏好。
 * [OUTPUT]: 验证搜索靠上居中且完整可见，阿语窄窗中搜索保留焦点与原文高亮，新建会话入口保留各主题的壁纸与悬停底色。
 * [POS]: node apps/web/test/sidebar-search-wallpaper.browser.mjs；截图写临时目录，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import sharp from 'sharp'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-sidebar-search-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#9dbcd6"/><stop offset="1" stop-color="#d8e5e9"/></linearGradient></defs><rect width="1600" height="1200" fill="url(#g)"/></svg>')).png().toBuffer()
const background = { image: 'data:image/png;base64,' + image.toString('base64'), opacity: 60, blur: 4, x: 50, y: 50 }
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const wallpaper of [false, true]) {
      const name = `${theme}-${wallpaper ? 'wallpaper' : 'plain'}`
      const context = await browser.newContext({ viewport: { width: 1440, height: 902 }, reducedMotion: 'reduce' })
      const errors = []
      await context.addInitScript(value => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: value })), wallpaper ? background : null)
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=session&sidebar&theme=${theme}&lang=zh&resource-locale`)
      const compose = page.getByRole('button', { name: '新建会话', exact: true })
      await compose.waitFor()
      await page.waitForFunction(value => document.documentElement.hasAttribute('data-custom-background') === value, wallpaper)
      if (wallpaper) {
        await page.mouse.move(1200, 800)
        assert.equal(await compose.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', `${name}：新建会话不铺白底`)
        await compose.hover()
        const colors = await compose.evaluate((node, theme) => {
          const probe = document.createElement('span')
          probe.style.backgroundColor = theme === 'light' ? 'rgb(0 0 0 / 4%)' : 'var(--theme-accent-veil)'
          node.append(probe)
          const expected = getComputedStyle(probe).backgroundColor
          probe.remove()
          return { actual: getComputedStyle(node).backgroundColor, expected }
        }, theme)
        assert.equal(colors.actual, colors.expected, `${name}：悬停使用侧栏半透明底色`)
      }
      await page.locator('.sidebar-search-toggle').click()
      const dialog = page.locator('.search-dialog')
      const input = dialog.locator('input')
      await dialog.waitFor()
      await input.fill('周报')
      assert.ok(await dialog.locator('.search-dialog-option').count(), `${name}：可搜索真实会话`)
      await page.keyboard.press('ArrowDown')
      for (const viewport of [{ width: 1440, height: 902 }, { width: 960, height: 600 }, { width: 390, height: 640 }]) {
        await page.setViewportSize(viewport)
        await dialog.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const layout = await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect()
          const footer = node.querySelector('.search-dialog-footer').getBoundingClientRect()
          const titlebar = document.querySelector('.app-titlebar').getBoundingClientRect().height
          return { position: getComputedStyle(node).position, x: rect.x, y: rect.y, width: rect.width, bottom: rect.bottom, footerBottom: footer.bottom, expectedTop: titlebar + innerHeight * .12 }
        })
        assert.equal(layout.position, 'fixed', `${name}：壁纸不覆盖弹窗定位`)
        assert.ok(Math.abs(layout.y - layout.expectedTop) < 2, `${name}：搜索靠上而非掉到窗口底部 ${JSON.stringify(layout)}`)
        assert.ok(Math.abs(layout.x + layout.width / 2 - viewport.width / 2) < 2, `${name}：水平居中`)
        assert.ok(layout.x >= 0 && layout.bottom <= viewport.height - 15 && layout.footerBottom <= viewport.height - 15, `${name}：搜索和底栏完整可见`)
        await page.screenshot({ path: join(output, `${name}-${viewport.width}.png`), animations: 'disabled' })
      }
      if (theme === 'light' && !wallpaper) {
        await page.setViewportSize({ width: 390, height: 800 })
        await page.evaluate(() => {
          const store = window.resourceLocalePreview.useSessions
          const sample = store.getState().sessions.find(session => !session.parent)
          store.setState({ sessions: [{ ...sample, id: 'unicode', title: 'مشروع Cafe\u0301', cwd: '/work/Cafe\u0301' }] })
        })
        const input = dialog.getByRole('combobox')
        await input.fill('CAFÉ')
        const hit = dialog.getByRole('option', { selected: true })
        await hit.waitFor()
        await page.evaluate(() => window.resourceLocalePreview.setLocale('ar'))
        await dialog.getByRole('combobox', { name: 'البحث في الجلسات والمشاريع' }).waitFor()
        assert.equal(await input.inputValue(), 'CAFÉ')
        assert.ok(await input.evaluate(node => node === document.activeElement))
        assert.equal(await hit.locator('mark').textContent(), 'Cafe\u0301')
        assert.equal(await hit.evaluate(node => getComputedStyle(node).direction), 'rtl')
        assert.ok(await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1
        }))
        await hit.click({ trial: true })
      }
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(errors, [], `${name}：无页面错误`)
      console.log(`通过 ${name}`)
      await context.close()
    }
  }
  console.log(`搜索位置与按钮回归通过，截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
