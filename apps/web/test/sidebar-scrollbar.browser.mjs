/**
 * [INPUT]: 真实工作台侧栏、四种主题与隔离预览数据。
 * [OUTPUT]: 验证固定侧栏及窄屏抽屉只在滚动时显示细滚动条，空闲及仅悬停隐藏，保留滚轮、焦点滚动、固定账号区和列表宽度。
 * [POS]: node apps/web/test/sidebar-scrollbar.browser.mjs；不连接真实账号。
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
  browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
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
        await page.locator('[data-mobile="true"] .sidebar-content').waitFor()
        await page.waitForFunction(() => document.querySelector('[data-mobile="true"]').getBoundingClientRect().x === 0)
      } else {
        await page.locator('.app-sidebar .sidebar-content').waitFor()
      }
      const list = page.locator('.sidebar-content')
      const footer = page.locator('[data-slot="sidebar-footer"]')
      const footerBefore = await footer.boundingBox()
      await list.evaluate(node => {
        const probe = document.createElement('div')
        probe.dataset.scrollProbe = ''
        probe.style.cssText = 'height:1600px;flex-shrink:0;display:flex;align-items:flex-end'
        const button = document.createElement('button')
        button.textContent = '滚动测试末项'
        probe.append(button)
        node.append(probe)
      })
      const scrollStyle = await list.evaluate(node => ({
        overflow: getComputedStyle(node).overflowY,
        width: getComputedStyle(node).scrollbarWidth,
        legacyDisplay: getComputedStyle(node, '::-webkit-scrollbar').display,
        legacyWidth: getComputedStyle(node, '::-webkit-scrollbar').width,
        gutter: node.offsetWidth - node.clientWidth,
        overflowing: node.scrollHeight > node.clientHeight,
      }))
      assert.equal(scrollStyle.overflow, 'auto', name + '：列表保留滚动')
      assert.equal(scrollStyle.width, 'auto', name + '：使用显式尺寸的滚动条')
      assert.equal(scrollStyle.legacyDisplay, 'block', name + '：显式滚动条可见')
      assert.equal(scrollStyle.legacyWidth, '6px', name + '：旧内核滚动条宽度为 6px')
      assert.ok(scrollStyle.gutter >= 6, name + '：滚动条实际占据可见宽度 ' + JSON.stringify(scrollStyle))
      assert.equal(scrollStyle.overflowing, true, name + '：确实有溢出内容')
      const thumbColor = () => list.evaluate(node => getComputedStyle(node, '::-webkit-scrollbar-thumb').backgroundColor)
      assert.equal(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：空闲时隐藏滑块')
      await list.hover()
      assert.equal(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：仅悬停不显示滑块')
      await page.mouse.wheel(0, 400)
      await page.waitForFunction(() => document.querySelector('.sidebar-content').scrollTop > 0 && document.querySelector('.sidebar-content').hasAttribute('data-scrolling'))
      assert.notEqual(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：滚动时显示滑块')
      await page.waitForFunction(() => !document.querySelector('.sidebar-content').hasAttribute('data-scrolling'))
      assert.equal(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：停止滚动后隐藏滑块')
      assert.equal(await list.evaluate(node => node.offsetWidth - node.clientWidth), scrollStyle.gutter, name + '：隐藏不改变列表宽度')
      await list.evaluate(node => node.querySelector('[data-scroll-probe] button').focus())
      await page.waitForFunction(() => {
        const node = document.querySelector('.sidebar-content')
        return node.scrollTop + node.clientHeight >= node.scrollHeight - 1
      })
      assert.notEqual(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：焦点滚动也显示滑块')
      await page.waitForFunction(() => !document.querySelector('.sidebar-content').hasAttribute('data-scrolling'))
      assert.equal(await thumbColor(), 'rgba(0, 0, 0, 0)', name + '：焦点滚动停止后隐藏滑块')
      assert.deepEqual(await footer.boundingBox(), footerBefore, name + '：滚动不移动底部账号区')
      await list.evaluate(node => {
        node.querySelector('[data-scroll-probe]').remove()
        node.scrollTop = 0
      })
      assert.deepEqual(errors, [], name + '：无页面错误')
      console.log('通过 ' + name)
      await context.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
