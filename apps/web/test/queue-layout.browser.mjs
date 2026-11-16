/**
 * [INPUT]: 真实会话、队列与生产样式，复用隔离预览运行时。
 * [OUTPUT]: 验证队列增高、折叠和清空时输入区不越界、最新消息可见且上翻阅读不被拉回。
 * [POS]: node apps/web/test/queue-layout.browser.mjs；不连接真实账号。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-queue-layout-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 600 } })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
    await page.goto(server.resolvedUrls.local[0] + 'test/session-controls-preview.html?scene=session&background&theme=light')
    await page.locator('.chat-history-reveal[data-transcript-revealed="true"]').waitFor()
    await page.evaluate(async () => {
      const { useSessions: store } = await import('/src/features/sessions/store.ts')
      const patch = changes => store.setState(s => ({ views: { ...s.views, 'preview-session': { ...s.views['preview-session'], ...changes } } }))
      window.queueLayout = { setCount: count => patch({ queue: { paused: false, messages: Array.from({ length: count }, (_, i) => ({ id: 'waiting-' + i, text: '等待发送 ' + i, attachments: [] })) } }) }
      patch({ messages: Array.from({ length: 30 }, (_, i) => ({ id: 'history-' + i, role: i % 2 ? 'assistant' : 'user', at: Date.now(), parts: [{ type: 'text', text: '第 ' + i + ' 条消息。用于核对队列增高后的阅读位置。' }] })), queue: { paused: false, messages: [] } })
    })
    const bottom = () => page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      return node.scrollHeight - node.clientHeight - node.scrollTop < 2
    })
    await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
    await bottom()
    for (const count of [0, 1, 3, 10]) {
      await page.evaluate(count => window.queueLayout.setCount(count), count)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await bottom()
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON()
        const pending = document.querySelector('.composer-pending')
        return { main: rect('.chat-main'), input: rect('.conversation-composer'), send: rect('.composer-send'), scroll: rect('.chat-scroll'), latest: rect('[data-message-id="history-29"]'), queueInside: !pending || Boolean(pending.closest('.composer-surface')), emptyHeight: pending?.getBoundingClientRect().height ?? 0 }
      })
      assert.ok(bounds.input.bottom <= bounds.main.bottom + 1, '整个输入区必须在面板内')
      assert.ok(bounds.send.bottom <= bounds.main.bottom + 1, '发送按钮不能越出面板')
      assert.ok(bounds.latest.bottom <= bounds.scroll.bottom + 1, '队列增高后最新消息必须仍在可视区')
      assert.ok(bounds.scroll.bottom <= bounds.input.top + 1, '队列和输入区不能覆盖消息滚动区')
      assert.ok(bounds.queueInside, '队列仍在原输入卡片内部')
      if (!count) assert.equal(bounds.emptyHeight, 0, '空队列不能留下横线或空白')
    }
    await page.locator('.pending-title').click()
    await bottom()
    await page.locator('.pending-title').click()
    await bottom()
    await page.screenshot({ path: join(output, width + '-queue.png') })
    await page.locator('.chat-scroll').hover()
    await page.mouse.wheel(0, -650)
    await page.waitForFunction(() => { const n = document.querySelector('.chat-scroll'); return n.scrollHeight - n.clientHeight - n.scrollTop > 300 })
    const before = await page.locator('.chat-scroll').evaluate(node => node.scrollTop)
    await page.evaluate(() => window.queueLayout.setCount(1))
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(Math.abs(await page.locator('.chat-scroll').evaluate(node => node.scrollTop) - before) < 2, '上翻阅读时队列变化不能把用户拉回底部')
    await page.evaluate(() => window.queueLayout.setCount(0))
    assert.equal(await page.locator('.pending-messages').count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('队列布局回归通过；截图：' + output)
} finally {
  await browser?.close()
  await server.close()
}
