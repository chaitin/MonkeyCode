/**
 * [INPUT]: 真实侧栏、四种主题与隔离预览中的归档任务。
 * [OUTPUT]: 验证归档时间按内容占位，长标题仅保留短渐隐，悬停、键盘和菜单切换不挤压标题，兼容窄屏抽屉。
 * [POS]: node apps/web/test/sidebar-archived-layout.browser.mjs；不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [1440, 390]) {
      const name = theme + '/' + width
      const context = await browser.newContext({ viewport: { width, height: 902 }, reducedMotion: 'reduce' })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(server.resolvedUrls.local[0] + 'test/session-controls-preview.html?background&scene=home&sidebar&theme=' + theme)
      if (width < 768) {
        await page.locator('.new-session-sidebar-toggle').click()
        await page.waitForFunction(() => document.querySelector('[data-mobile="true"]').getBoundingClientRect().x === 0)
      }
      await page.locator('.sidebar-content').waitFor()
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const now = new Date()
        useSessions.setState(state => ({
          sessions: [...state.sessions, ...[
            ['recent', new Date(now.getTime() - 120_000).toISOString()],
            ['old', new Date(now.getFullYear() - 1, 8, 15).toISOString()],
          ].map(([id, archivedAt]) => ({
            id: 'archive-' + id, title: '这是一条需要完整阅读且不应被时间前留白提前遮住的归档任务标题',
            cwd: '/workspace', status: 'idle', updatedAt: archivedAt, archivedAt,
          }))],
        }))
      })
      await page.locator('.sidebar-archived-toggle').click()
      await page.mouse.move(width - 1, 901)
      const row = id => page.locator('[data-context-session="archive-' + id + '"]')
      const measure = id => row(id).evaluate(node => {
        const link = node.querySelector('[data-sidebar="menu-button"]')
        const title = node.querySelector('.sidebar-title')
        const time = node.querySelector('.sidebar-archived-time')
        const titleRect = title.getBoundingClientRect(), timeRect = time.getBoundingClientRect()
        const style = getComputedStyle(title)
        return {
          titleWidth: titleRect.width, timeWidth: timeRect.width,
          gap: timeRect.left - titleRect.right,
          fade: style.getPropertyValue('--sidebar-title-fade').trim(),
          clear: style.getPropertyValue('--sidebar-title-clear').trim(),
          timeOpacity: getComputedStyle(time).opacity,
          actionOpacity: getComputedStyle(node.querySelector('[data-sidebar="menu-action"]')).opacity,
          padding: getComputedStyle(link).paddingRight,
          rightGap: link.getBoundingClientRect().right - timeRect.right,
        }
      })
      const recent = await measure('recent'), old = await measure('old')
      for (const initial of [recent, old]) {
        assert.equal(initial.gap, 4, name + '：标题与时间之间只留 4px')
        assert.equal(initial.fade, '8px', name + '：只留 8px 渐隐')
        assert.equal(initial.clear, '0px', name + '：不额外清空标题末尾')
        assert.equal(initial.timeOpacity, '1', name + '：默认展示时间')
        assert.equal(initial.padding, width < 768 ? '28px' : '8px', name + '：仅给常显菜单留位')
        assert.equal(initial.rightGap, width < 768 ? 28 : 8, name + '：时间不与菜单重叠')
      }
      assert.ok(old.timeWidth > recent.timeWidth, name + '：跨年日期占位更宽')
      assert.ok(Math.abs((recent.titleWidth - old.titleWidth) - (old.timeWidth - recent.timeWidth)) < 1, name + '：短时间省下的空间全部交给标题')
      const current = row('recent'), link = current.locator('[data-sidebar="menu-button"]')
      const time = current.locator('.sidebar-archived-time')
      const action = current.locator('[data-sidebar="menu-action"]')
      await link.hover({ position: { x: 50, y: 13 } })
      assert.equal((await measure('recent')).timeOpacity, '1', name + '：整行悬停不隐藏时间')
      assert.equal((await measure('recent')).titleWidth, recent.titleWidth, name + '：悬停不缩短标题')
      assert.equal((await measure('recent')).fade, '8px', name + '：悬停不扩大渐隐')
      await time.hover()
      assert.equal((await measure('recent')).timeOpacity, '0', name + '：指向时间才让位')
      assert.equal((await measure('recent')).actionOpacity, '1', name + '：三个点可见')
      await action.click()
      await page.waitForFunction(() => document.querySelector('[data-context-session="archive-recent"] [data-sidebar="menu-action"]').getAttribute('aria-expanded') === 'true')
      await page.mouse.move(width - 1, 901)
      assert.equal((await measure('recent')).timeOpacity, '0', name + '：菜单打开时隐藏时间')
      assert.equal((await measure('recent')).titleWidth, recent.titleWidth, name + '：菜单打开不改变标题宽度')
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-context-session="archive-recent"] .sidebar-title')).getPropertyValue('--sidebar-title-fade').trim() === '8px')
      assert.equal((await measure('recent')).clear, '0px', name + '：菜单打开仍不扩大渐隐')
      await page.keyboard.press('Escape')
      await link.focus()
      assert.equal((await measure('recent')).timeOpacity, '0', name + '：键盘聚焦时给菜单让位')
      assert.equal((await measure('recent')).actionOpacity, '1', name + '：键盘可发现菜单')
      await link.evaluate(node => node.blur())
      assert.equal((await measure('recent')).timeOpacity, '1', name + '：失焦恢复时间')
      assert.deepEqual(errors, [], name + '：无页面错误')
      console.log('通过 ' + name)
      await context.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
