/**
 * [INPUT]: 真实首页输入框、创建页、正式会话和生产样式；预览根节点启用与应用相同的 StrictMode。
 * [OUTPUT]: 从鼠标点击和回车发送逐帧验证首条气泡确实移动并自然完成，生命周期清理不冒充完成，交接不重播；覆盖宽窄屏和减少动态效果。
 * [POS]: node apps/web/test/session-creation-submit.browser.mjs；不暂停或手动完成动画，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error',
  plugins: [{
    name: 'creation-submit-strict-root', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      const imports = "import { createElement, Fragment, useState } from 'react'"
      const content = 'const content = createElement(Fragment, null,'
      assert.ok(source.includes(imports) && source.includes(content))
      return source.replace(imports, "import { createElement, Fragment, StrictMode, useState } from 'react'")
        .replace(content, 'const content = createElement(StrictMode, null,')
    },
  }],
  server: { host: '127.0.0.1', port: 0, watch: null },
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const action of ['click', 'enter']) {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
        await page.addInitScript(() => {
          const state = window.creationSubmit = { animations: [] }
          const animate = Element.prototype.animate
          Element.prototype.animate = function (...args) {
            const animation = animate.apply(this, args)
            if (!this.classList.contains('message-arrival-snapshot')) return animation
            const node = this
            const record = { completed: false, canceled: false, frames: [] }
            state.animations.push(record)
            void animation.finished.then(() => { record.completed = true }, () => { record.canceled = true })
            const sample = () => {
              if (!node.isConnected) return
              const style = getComputedStyle(node)
              record.frames.push({ time: animation.currentTime, y: new DOMMatrix(style.transform).m42, opacity: Number(style.opacity), session: Boolean(document.querySelector('.session-page-header')) })
              requestAnimationFrame(sample)
            }
            requestAnimationFrame(sample)
            return animation
          }
        })
        await page.goto(new URL('/test/session-controls-preview.html?scene=home&idle&background&theme=light', server.resolvedUrls.local[0]).href)
        const input = page.locator('.new-session-page textarea')
        await input.fill('验证创建任务首条气泡的连续动画')
        if (action === 'click') await page.locator('.new-session-page .composer-send').click()
        else await input.press('Enter')
        await page.locator('.session-page-header').waitFor()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const records = await page.evaluate(() => window.creationSubmit.animations)
        const complete = records.filter(record => record.completed)
        if (reducedMotion === 'no-preference') {
          assert.equal(complete.length, 1, '真实发送必须自然完成一次动画，不能在首帧前被清理：' + JSON.stringify(records))
          const frames = complete[0].frames
          assert.ok(frames.length >= 3, '至少连续三帧可见运动：' + JSON.stringify(records))
          assert.ok(Math.max(...frames.map(frame => frame.y)) - Math.min(...frames.map(frame => frame.y)) > 24, '逐帧确认位移，不只检查是否调用动画')
          assert.ok(frames.every(frame => !frame.session), '正式会话只在首条入场完成后接手')
        } else assert.equal(records.length, 0, '减少动态效果时直接显示')
        assert.equal(await page.locator('.message-arrival-snapshot').count(), 0)
        assert.equal(await page.locator('.chat-main [data-message-arrival]').count(), 0)
        assert.equal(await page.locator('.chat-main .chat-message[data-role="user"]').evaluate(node => getComputedStyle(node).visibility), 'visible')
        assert.deepEqual(errors, [])
        console.log('真实首页发送动画通过', { width, action, reducedMotion, completed: complete.length, frames: complete[0]?.frames.length ?? 0 })
        await page.close()
      }
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
