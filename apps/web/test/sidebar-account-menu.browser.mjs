/**
 * [INPUT]: 真实工作台、账户菜单、主题 Provider、积分夹具和隔离 Chromium。
 * [OUTPUT]: 验证账号行外扩高亮底边与右侧面板对齐，冰川蓝账号行悬停、键盘聚焦与展开高亮可见，四种主题账户卡片完整展开，冰川蓝与磨砂灰相互切换无多余滚动条，窄矮窗口可滚动到底，账号与设置不带子菜单箭头，主题子菜单箭头和五项主题菜单保留；有积分数据也不展示积分区，打开菜单不读取积分。
 * [POS]: node apps/web/test/sidebar-account-menu.browser.mjs；只访问本机夹具，截图保存临时目录。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-account-menu-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
const background = { image: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#6aa6cb"/></svg>'), opacity: 30, blur: 4 }
const errors = [], external = []
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  console.log(`账户菜单验收截图：${output}`)
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const withWallpaper of [false, true]) {
    const name = `${theme}-${withWallpaper ? 'wallpaper' : 'plain'}`
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' })
    await context.addInitScript(value => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: value })), withWallpaper ? background : null)
    await context.route('**/*', route => {
      const url = route.request().url()
      if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=session&sidebar&theme=${theme}`)
    await page.locator('.conversation-composer').waitFor()
    await page.waitForFunction(expected => {
      const root = document.documentElement
      const named = expected === 'century-blue' || expected === 'textured-gray' ? expected : ''
      return (root.dataset.theme ?? '') === named && root.classList.contains('dark') === (expected === 'dark' || expected === 'textured-gray')
    }, theme)
    await page.evaluate(async () => {
      const { useBilling } = await import('/src/features/billing/store.ts')
      useBilling.setState({
        overview: { account: { id: 'preview-credit', user_id: 'me', balance: '10000', quota: '10000', period_start_at: '2026-11-01T00:00:00Z', period_end_at: '2026-12-01T00:00:00Z' }, policy: { enabled: true }, fetchedAt: '2026-11-02T00:00:00Z' },
        overviewIssue: null,
        refreshOverview: async () => { throw new Error('账户菜单不应读取积分') },
      })
    })
    const trigger = page.locator('.sidebar-user-button')
    const menu = page.locator('.sidebar-account-card[role="menu"]')
    const alignment = await trigger.evaluate(node => {
      const highlight = getComputedStyle(node, '::before')
      const panel = document.querySelector('.session-workspace-chat')
      return {
        accountBottom: node.getBoundingClientRect().bottom - parseFloat(highlight.bottom),
        panelBottom: panel.getBoundingClientRect().bottom,
      }
    })
    assert.ok(Math.abs(alignment.accountBottom - alignment.panelBottom) <= 1, `${name}：账号行高亮底边与右侧面板对齐 ${JSON.stringify(alignment)}`)
    const checkAccountHighlight = async (state) => {
      if (theme !== 'century-blue' || withWallpaper) return
      const colors = await trigger.evaluate(node => ({
        highlight: getComputedStyle(node, '::before').backgroundColor,
        button: getComputedStyle(node).backgroundColor,
        surface: getComputedStyle(node.closest('[data-slot="sidebar-inner"]')).backgroundColor,
      }))
      assert.notEqual(colors.highlight, 'rgba(0, 0, 0, 0)', `${name}：${state}高亮不透明`)
      assert.notEqual(colors.highlight, colors.surface, `${name}：${state}高亮与侧栏底色不同`)
      assert.equal(colors.button, 'rgba(0, 0, 0, 0)', `${name}：${state}只画外扩高亮，不叠加贴头像的内层底色`)
    }
    if (theme === 'century-blue' && !withWallpaper) {
      await trigger.hover()
      await checkAccountHighlight('悬停')
      await page.screenshot({ path: join(output, `${name}-account-hover.png`), animations: 'disabled' })
      await page.mouse.move(600, 400)
      await trigger.focus()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await trigger.evaluate(node => node.matches(':focus-visible')), true, '使用键盘回到账号行')
      await checkAccountHighlight('键盘聚焦')
      await trigger.evaluate(node => node.blur())
    }
    const checkExpanded = async () => {
      await menu.waitFor()
      const size = await menu.evaluate(node => ({ height: node.clientHeight, content: node.scrollHeight, overflowX: getComputedStyle(node).overflowX }))
      assert.equal(await menu.locator('.sidebar-account-status, .sidebar-account-figures, .sidebar-account-action').count(), 0, `${name}：不展示积分区`)
      assert.equal(await menu.getByText('查看积分', { exact: true }).count(), 0)
      assert.equal(await menu.getByRole('menuitem').first().textContent(), '账号', `${name}：菜单从账号项开始`)
      for (const label of ['账号', '设置']) {
        const item = menu.getByRole('menuitem', { name: label, exact: true })
        assert.equal(await item.locator('svg').count(), 1, `${name}：${label}仅保留左侧功能图标，不带子菜单箭头`)
        assert.equal(await item.getAttribute('aria-haspopup'), null, `${name}：${label}不是子菜单入口`)
      }
      assert.equal(await menu.getByRole('menuitem', { name: '主题', exact: true }).locator('svg').count(), 2, `${name}：真正的主题子菜单保留箭头`)
      assert.equal(size.content, size.height, `${name}：窗口放得下时没有纵向滚动条`)
      assert.equal(size.overflowX, 'hidden', `${name}：不出现横向滚动条`)
    }
    await trigger.click()
    await page.mouse.move(600, 400)
    await checkAccountHighlight('菜单打开后移开鼠标')
    await checkExpanded()
    await menu.getByRole('menuitem', { name: '主题', exact: true }).hover()
    const themes = page.locator('[data-slot="dropdown-menu-sub-content"]')
    await themes.waitFor()
    assert.equal(await themes.getByRole('menuitemradio').count(), 5, '主题子菜单保留全部五个选项')
    if (theme === 'century-blue' || theme === 'textured-gray') {
      const next = theme === 'century-blue' ? 'textured-gray' : 'century-blue'
      await themes.getByRole('menuitemradio', { name: next === 'textured-gray' ? '磨砂灰' : '冰川蓝', exact: true }).click()
      await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, next)
      await checkExpanded()
      await page.keyboard.press('Escape')
      await themes.waitFor({ state: 'hidden' })
    } else {
      await page.keyboard.press('Escape')
      await themes.waitFor({ state: 'hidden' })
    }
    await page.screenshot({ path: join(output, `${name}-expanded.png`), animations: 'disabled' })
    await page.setViewportSize({ width: 800, height: 240 })
    await page.waitForFunction(() => {
      const node = document.querySelector('.sidebar-account-card')
      if (!node) return false
      const bounds = node.getBoundingClientRect()
      return node.scrollHeight > node.clientHeight && bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth
    })
    await menu.hover()
    await page.mouse.wheel(0, 10000)
    await page.waitForFunction(() => {
      const node = document.querySelector('.sidebar-account-card')
      return node.scrollTop + node.clientHeight >= node.scrollHeight - 1
    })
    const logout = await menu.getByRole('menuitem', { name: '退出登录', exact: true }).boundingBox()
    const bounds = await menu.boundingBox()
    assert.ok(logout.y >= bounds.y && logout.y + logout.height <= bounds.y + bounds.height, '滚动后退出登录完整可见')
    await page.screenshot({ path: join(output, `${name}-small.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await context.close()
    console.log(`通过 ${name}`)
  }
  assert.deepEqual(errors, [], '无页面错误')
  assert.deepEqual(external, [], '不访问外部网络')
  console.log(`账户菜单浏览器验收通过，截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
