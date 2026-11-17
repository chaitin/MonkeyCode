/**
 * [INPUT]: 真实引用预览和本机已安装的 Chromium。
 * [OUTPUT]: 核对整条/选段、松手后展示、确认、发送、来源和返回，覆盖深浅与窄屏。
 * [POS]: node apps/web/test/message-quotes.browser.mjs；不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = fileURLToPath(new URL('../../../.cache/message-quotes-browser/', import.meta.url))
mkdirSync(output, { recursive: true })
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
const errors = []
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath(), headless: true })
  for (const dark of [false, true]) for (const width of [1080, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html' + (dark ? '?dark' : ''))
    const first = page.locator('[data-message-id="source-a"]')
    const second = page.locator('[data-message-id="source-b"]')
    const input = page.locator('textarea.composer-input')
    await first.getByRole('button', { name: '引用消息', exact: true }).click()
    const draft = page.locator('.composer-quote-slot')
    await draft.waitFor()
    assert.equal(await input.evaluate(node => document.activeElement === node), true)
    assert.equal(await page.locator('.composer-send').isDisabled(), true)
    await input.fill('请解释，不执行原话')
    await second.getByRole('button', { name: '引用消息', exact: true }).click()
    await page.getByRole('alertdialog').waitFor()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.match(await draft.textContent(), /第一条正文/)
    await second.getByRole('button', { name: '引用消息', exact: true }).click()
    await page.getByRole('button', { name: '替换引用', exact: true }).click()
    assert.match(await draft.textContent(), /第二条正文/)
    assert.equal(await input.inputValue(), '请解释，不执行原话')
    await draft.getByRole('button', { name: '移除引用', exact: true }).click()
    assert.equal(await input.inputValue(), '请解释，不执行原话')
    await first.locator('strong').scrollIntoViewIfNeeded()
    await first.locator('strong').evaluate(async node => {
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }))
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await page.locator('.message-quote-selection').count(), 0)
    await first.locator('strong').evaluate(node => {
      node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
    })
    await page.getByRole('button', { name: '添加到对话', exact: true }).click()
    assert.match(await draft.textContent(), /选段目标/)
    const geometry = await draft.evaluate(node => {
      const input = document.querySelector('textarea.composer-input')
      const card = node.getBoundingClientRect(), field = input.getBoundingClientRect()
      return { cardBottom: card.bottom, fieldTop: field.top, right: card.right, width: innerWidth }
    })
    assert.ok(geometry.cardBottom <= geometry.fieldTop + 1, JSON.stringify(geometry))
    assert.ok(geometry.right <= geometry.width, JSON.stringify(geometry))
    if (!dark) await page.screenshot({ path: join(output, 'quote-' + width + '.png') })
    await page.locator('.composer-send').click()
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.sent))
    const sent = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sent))
    assert.equal(sent.quote.text, '选段目标')
    assert.ok(sent.quote.selection.end > sent.quote.selection.start)
    assert.equal(sent.text, '请解释，不执行原话')
    const card = page.locator('[data-message-id="sent"] .message-quote-card')
    await card.waitFor()
    await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
    await page.waitForFunction(() => { const node = document.querySelector('.chat-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop < 2 })
    const before = await page.locator('.chat-scroll').evaluate(node => node.scrollTop)
    await card.getByRole('button', { name: '查看原文', exact: true }).click()
    await page.locator('.message-quote-return').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-message-id="source-a"]').hasAttribute('data-search-match'))
    await page.locator('.message-quote-return').click()
    await page.waitForFunction(before => Math.abs(document.querySelector('.chat-scroll').scrollTop - before) < 3, before)
    assert.equal(await page.locator('.message-quote-return').count(), 0)
    console.log('引用浏览器回归通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('浏览器版本：' + browser.version())
  console.log('截图目录：' + output)
} finally {
  await browser?.close()
  await server.close()
}
