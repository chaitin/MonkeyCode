/**
 * [INPUT]: 真实引用和混合附件预览和本机 Chromium 或 Electron 22。
 * [OUTPUT]: 验证单段引用、独立来源、混合附件等宽网格、长标题、逐项移除和窄栏滚动。
 * [POS]: node apps/web/test/message-quotes.browser.mjs [--electron22]；不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
const { chromium, _electron } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = fileURLToPath(new URL('../../../.cache/message-quotes-browser/', import.meta.url))
mkdirSync(output, { recursive: true })
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
try {
  if (legacy) {
    const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-multi-quotes-')), outDir = join(temporary, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/message-quotes-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(temporary, 'win7-css.json'), pages: ['test/message-quotes-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(temporary, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(temporary, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1080, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    window.on('pageerror', error => errors.push(error.message))
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0, watch: null } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const dark of [false, true]) for (const width of [1080, 390]) {
    const page = app ? window : await browser.newPage({ viewport: { width, height: 900 } })
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
    else page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html' + (dark ? '?dark' : ''))
    const first = page.locator('[data-message-id="source-a"]')
    const second = page.locator('[data-message-id="source-b"]')
    const input = page.locator('textarea.composer-input')
    await first.hover()
    await first.getByRole('button', { name: '引用消息', exact: true }).click()
    const draft = page.locator('.composer-attachments')
    await draft.waitFor()
    assert.equal(await input.evaluate(node => document.activeElement === node), true)
    assert.equal(await page.locator('.composer-send').isDisabled(), true)
    await input.fill('请解释，不执行原话')
    await second.hover()
    await second.getByRole('button', { name: '引用消息', exact: true }).click()
    await page.getByRole('alertdialog').waitFor()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.match(await draft.textContent(), /第一条正文/)
    await second.hover()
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
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + 'quote-' + (dark ? 'dark-' : 'light-') + width + '.png') })
    await page.locator('.composer-send').click()
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.sent))
    const sent = await page.evaluate(() => JSON.parse(document.documentElement.dataset.sent))
    assert.equal(sent.quote.text, '选段目标')
    assert.ok(sent.quote.selection.end > sent.quote.selection.start)
    assert.equal(sent.text, '请解释，不执行原话')
    const card = page.locator('[data-message-id="sent"] .message-quote-chip')
    await card.waitFor()
    await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
    await page.waitForFunction(() => { const node = document.querySelector('.chat-scroll'); return node.scrollHeight - node.clientHeight - node.scrollTop < 2 })
    const before = await page.locator('.chat-scroll').evaluate(node => node.scrollTop)
    await card.locator('.message-quote-chip-trigger').click()
    await page.locator('.message-quote-hover[data-open]').getByRole('button', { name: '查看原文', exact: true }).click()
    await page.locator('.message-quote-return').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-message-id="source-a"]').hasAttribute('data-search-match'))
    await page.locator('.message-quote-return').click()
    await page.waitForFunction(before => Math.abs(document.querySelector('.chat-scroll').scrollTop - before) < 3, before)
    assert.equal(await page.locator('.message-quote-return').count(), 0)
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 引用验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?mixed' + (dark ? '&dark' : ''))
    const mixedAttachments = page.locator('.composer-attachments')
    await page.waitForFunction(() => document.querySelectorAll('.composer-attachments .attachment-card').length === 6)
    const mixedImage = mixedAttachments.locator('.attachment-image')
    await mixedImage.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('.composer-attachments .attachment-image')?.getAttribute('data-state') === 'ready')
    const sizes = await page.locator('.attachment-grid').evaluateAll(grids => grids.map(grid => ({
      width: grid.clientWidth, scrollWidth: grid.scrollWidth,
      cards: [...grid.querySelectorAll('.attachment-card')].map(card => {
        const rect = card.getBoundingClientRect(), style = getComputedStyle(card)
        const label = card.querySelector('.attachment-card-title')
        return { width: rect.width, height: rect.height, border: style.borderTopWidth,
          ellipsis: label && getComputedStyle(label).textOverflow }
      }),
    })))
    for (const grid of sizes) {
      assert.ok(grid.scrollWidth <= grid.width + 1, JSON.stringify(grid))
      for (const card of grid.cards) {
        assert.ok(Math.abs(card.height - 28) < 1, JSON.stringify(card))
        assert.equal(card.border, '0px')
        assert.equal(card.ellipsis, 'ellipsis')
        assert.ok(Math.abs(card.width - grid.cards[0].width) < 1, JSON.stringify(grid))
      }
    }
    await mixedImage.click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await mixedAttachments.evaluate(node => { node.scrollTop = 0 })
    await page.screenshot({ path: join(output, (legacy ? 'electron22-' : 'chromium-') + 'mixed-' + (dark ? 'dark-' : 'light-') + width + '.png') })
    const originalSize = await mixedAttachments.evaluate(node => ({
      card: node.querySelector('.attachment-card').getBoundingClientRect().width,
      available: node.clientWidth,
    }))
    await mixedAttachments.locator('[data-attachment-kind="canvas"] .attachment-card-action').first().click()
    assert.equal(await mixedAttachments.locator('[data-attachment-kind="canvas"]').count(), 1)
    assert.equal(await mixedAttachments.locator('.message-quote-chip').count(), 1)
    assert.equal(await input.inputValue(), '请统一调整这些附件')
    for (let index = 0; index < 4; index++) {
      await mixedAttachments.locator('.composer-file .attachment-card-action').first().click()
    }
    assert.equal(await mixedAttachments.locator('.attachment-card').count(), 1)
    const singleWidth = await mixedAttachments.locator('.attachment-card').evaluate(node => node.getBoundingClientRect().width)
    const availableChange = await mixedAttachments.evaluate(node => node.clientWidth) - originalSize.available
    assert.ok(Math.abs(singleWidth - originalSize.card) <= Math.abs(availableChange) + 1, '最后一项不拉伸填满整行，仅允许滚动条消失后恢复的宽度')
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 混合附件验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    if (!app) await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('截图目录：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
