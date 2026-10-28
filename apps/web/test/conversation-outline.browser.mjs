/**
 * [INPUT]: 真实大纲与消息流、隔离历史夹具、本机 Chromium。
 * [OUTPUT]: 深浅色/窄窗的刻度、限高大纲及滚轮滚动、跨页跳转及回看稳定性证据。
 * [POS]: node apps/web/test/conversation-outline.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-outline-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
let browser
const errors = []
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const [width, height, dark, touch] of [[1280, 900, false, false], [1280, 700, true, false], [390, 700, false, true], [800, 360, true, false]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: dark ? 'reduce' : 'no-preference', hasTouch: touch })
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15_000)
    const origin = new URL(server.resolvedUrls.local[0]).origin
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && new URL(route.request().url()).origin !== origin ? route.abort() : route.continue())
    await page.goto(`${origin}/test/conversation-outline-preview.html?${dark ? 'dark&en' : ''}`)
    const ticks = page.locator('.conversation-outline-dot')
    await ticks.first().waitFor()
    assert.equal(await ticks.count(), 12)
    assert.deepEqual(await ticks.locator('span').evaluateAll(nodes => [...new Set(nodes.map(node => node.style.transform))]), ['scaleX(0.25)'], '默认所有刻度等长')
    assert.equal(await page.locator('.conversation-outline-toggle, .conversation-outline-panel').count(), 0)
    assert.equal(await page.locator('.conversation-outline button').count(), 12, '收起时只留轮次刻度')
    await page.screenshot({ path: join(output, `${width}-${height}-${dark ? 'dark' : 'light'}-rail.png`), animations: 'disabled' })
    if (touch) await ticks.first().tap()
    else await ticks.first().hover()
    const panel = page.locator('.conversation-outline-panel')
    await panel.waitFor()
    assert.equal(await page.locator('.conversation-outline-entry').count(), 40, '大纲列出每一轮，不只是十二格刻度')
    assert.ok((await panel.textContent()).includes('40. 长对话里没有加载的历史也要能跳转'))
    assert.equal(await page.locator('.conversation-outline-preview').count(), 0)
    const scales = await ticks.locator('span').evaluateAll(nodes => nodes.map(node => node.style.transform))
    assert.deepEqual(scales.slice(0, 4), ['scaleX(1)', 'scaleX(0.68)', 'scaleX(0.44)', 'scaleX(0.25)'])
    const bounds = await panel.boundingBox()
    const body = await page.locator('.chat-body').boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, '大纲不横向溢出')
    assert.ok(bounds.y >= body.y - 1 && bounds.y + bounds.height <= body.y + body.height + 1, '大纲留在正文上下边界内')
    assert.ok(bounds.height <= Math.min(360, body.height - 16) + 1, '大纲最高 360px，矮窗口仍保留上下留白')
    const list = page.locator('.conversation-outline-body')
    assert.equal(await list.evaluate(node => node.scrollHeight > node.clientHeight), true, '完整大纲超出限高后可滚动')
    await list.hover()
    const listScrollTop = await list.evaluate(node => node.scrollTop)
    const chatScrollTop = await page.locator('.chat-scroll').evaluate(node => node.scrollTop)
    await page.mouse.wheel(0, 200)
    await page.waitForFunction(before => document.querySelector('.conversation-outline-body').scrollTop > before, listScrollTop)
    assert.equal(await page.locator('.chat-scroll').evaluate(node => node.scrollTop), chatScrollTop, '滚轮只滚动大纲，不带动正文')
    await page.screenshot({ path: join(output, `${width}-${height}-${dark ? 'dark' : 'light'}-outline.png`), animations: 'disabled' })
    if (touch) await page.locator('header strong').tap()
    else await page.mouse.move(width - 1, 1)
    await panel.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => {
      const ticks = [...document.querySelectorAll('.conversation-outline-dot > span')]
      return ticks.every(node => Math.abs(node.getBoundingClientRect().width - 4) < 0.01)
    })
    await ticks.first().click()
    await page.waitForFunction(() => JSON.parse(document.documentElement.dataset.jump || '{}').messageId === 'u0')
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-message-id="u0"]')?.getBoundingClientRect()
      const scroll = document.querySelector('.chat-scroll')?.getBoundingClientRect()
      return row && scroll && Math.abs(row.top - scroll.top - 12) < 2
    })
    assert.equal(await page.locator('[data-message-id="u0"]').count(), 1, '换页后确实加载并定位历史消息')
    assert.equal(await ticks.first().getAttribute('aria-current'), 'true')
    await page.locator('header button').focus()
    await page.keyboard.press('Tab')
    await panel.waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await page.locator('.chat-latest-button').click()
    await page.waitForFunction(() => {
      const scroll = document.querySelector('.chat-scroll')
      return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 2
    })
    await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = 200 })
    await page.waitForFunction(() => document.querySelector('.chat-latest-button'))
    const scrollTop = await page.locator('.chat-scroll').evaluate(node => node.scrollTop)
    await page.locator('button').filter({ hasText: '追加输出' }).click()
    // 等实际内容增长后的布局与贴底回调执行，不只检查点击那一帧。
    await page.evaluate(() => new Promise(resolve => {
      let frames = 0
      const next = () => ++frames >= 30 ? resolve() : requestAnimationFrame(next)
      requestAnimationFrame(next)
    }))
    assert.ok(Math.abs(await page.locator('.chat-scroll').evaluate(node => node.scrollTop) - scrollTop) < 2, '最新区间追加流式输出不拉走回看位置')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (dark) assert.equal(await ticks.first().locator('span').evaluate(node => getComputedStyle(node).transitionDuration), '0s')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log(`对话导航浏览器验收通过；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
