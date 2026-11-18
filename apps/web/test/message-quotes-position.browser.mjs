/**
 * [INPUT]: 真实 Markdown 短列表、选区工具条、生产样式和 Chromium 或 Electron 22。
 * [OUTPUT]: 验证单行原生矩形与跨列表文字锚点、反向选择、顶部翻转、复制和添加，覆盖宽窄及深浅主题。
 * [POS]: node apps/web/test/message-quotes-position.browser.mjs [--electron22]；隔离账号，不代替 Win7 真机。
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
const output = fileURLToPath(new URL('../../../.cache/quote-position-browser/', import.meta.url))
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
mkdirSync(output, { recursive: true })
let server, browser, app, window
const errors = []

async function selectList(page, reverse = false, single = false) {
  await page.locator('[data-message-id="source-a"] .conversation-search-text').first().evaluate(async (body, { reverse, single }) => {
    const nodes = item => {
      const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT), result = []
      while (walker.nextNode()) if (walker.currentNode.textContent.trim()) result.push(walker.currentNode)
      return result
    }
    const items = body.querySelectorAll('li'), first = nodes(single ? body.querySelector('p') : items[0])[0], last = single ? first : nodes(items[2])[0]
    body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    const selection = window.getSelection()
    selection.removeAllRanges()
    if (reverse) selection.setBaseAndExtent(last, 6, first, 3)
    else selection.setBaseAndExtent(first, 3, last, 6)
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (document.querySelector('.message-quote-selection')) throw new Error('拖选期间不应展示工具条')
    body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
  }, { reverse, single })
  await page.locator('.message-quote-selection').waitFor()
  return page.evaluate(() => {
    const range = window.getSelection().getRangeAt(0)
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT), fragments = [], parts = []
    for (let node = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer : walker.nextNode(); node; node = walker.nextNode()) {
      if (range.comparePoint(node, node.length) < 0 || range.comparePoint(node, 0) > 0) continue
      const from = node === range.startContainer ? range.startOffset : 0
      const to = node === range.endContainer ? range.endOffset : node.length
      if (from >= to || !node.textContent.slice(from, to).trim()) continue
      const text = document.createRange()
      text.setStart(node, from); text.setEnd(node, to)
      parts.push(text.toString())
      fragments.push(...text.getClientRects())
    }
    const rect = value => ({ left: value.left, right: value.right, top: value.top, bottom: value.bottom, width: value.width, height: value.height })
    const left = Math.min(...fragments.map(value => value.left)), right = Math.max(...fragments.map(value => value.right))
    const top = Math.min(...fragments.map(value => value.top)), bottom = Math.max(...fragments.map(value => value.bottom))
    const toolbar = rect(document.querySelector('.message-quote-selection').getBoundingClientRect())
    const above = top - toolbar.height - 8
    return {
      native: rect(range.getBoundingClientRect()), text: { left, right, top, bottom },
      expectedLeft: Math.max(8, Math.min((left + right - toolbar.width) / 2, innerWidth - toolbar.width - 8)),
      expectedTop: Math.max(8, Math.min(above >= 8 ? above : bottom + 8, innerHeight - toolbar.height - 8)),
      selectedText: parts.join('').replace(/\s+/gu, ' ').trim(), toolbar,
    }
  })
}
function check(geometry) {
  assert.ok(Math.abs(geometry.toolbar.left - geometry.expectedLeft) < 1, JSON.stringify(geometry))
  assert.ok(Math.abs(geometry.toolbar.top - geometry.expectedTop) < 1, JSON.stringify(geometry))
}
try {
  if (legacy) {
    const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-quote-position-')), outDir = join(temporary, 'dist-win7')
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
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?position' + (dark ? '&dark' : ''))
    const body = page.locator('[data-message-id="source-a"] .conversation-search-text').first()
    await body.locator('li').first().waitFor()
    await body.scrollIntoViewIfNeeded()
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { document.documentElement.dataset.copied = text } } }))
    const prefix = (legacy ? 'electron22-' : 'chromium-') + (dark ? 'dark-' : 'light-') + width
    const single = await selectList(page, false, true)
    check(single)
    assert.ok(single.toolbar.left > 8 && single.toolbar.top > 8, JSON.stringify(single))
    await page.screenshot({ path: join(output, prefix + '-single.png') })
    const forward = await selectList(page)
    check(forward)
    assert.ok(forward.text.top >= 0 && forward.text.bottom <= 900, JSON.stringify(forward))
    if (width === 1080) assert.ok(forward.native.width > forward.text.right - forward.text.left + 200, JSON.stringify(forward))
    await page.screenshot({ path: join(output, prefix + '.png') })
    await page.getByRole('button', { name: '复制', exact: true }).click()
    assert.match(await page.locator('.message-quote-selection').textContent(), /已复制/)
    const copied = await page.evaluate(() => document.documentElement.dataset.copied)
    assert.match(copied, /色视觉，内嵌原创矢量插画。 三日白昼按钮切换，支持键盘操作。 包含嘉宾介绍/)
    const backward = await selectList(page, true)
    check(backward)
    assert.ok(Math.abs(backward.toolbar.left - forward.toolbar.left) < 1)
    await page.getByRole('button', { name: '添加到对话', exact: true }).click()
    assert.equal(await page.locator('.message-quote-selection').count(), 0)
    assert.equal(await page.locator('.message-quote-chip').count(), 1)
    assert.match(await page.locator('.message-quote-chip').textContent(), /色视觉/)
    await body.evaluate(body => {
      const bounds = body.getBoundingClientRect()
      body.style.position = 'fixed'
      body.style.left = bounds.left + 'px'
      body.style.width = bounds.width + 'px'
      body.style.top = '0px'
      const text = document.createRange()
      const walker = document.createTreeWalker(body.querySelector('li'), NodeFilter.SHOW_TEXT)
      text.selectNodeContents(walker.nextNode())
      body.style.top = 12 - text.getBoundingClientRect().top + 'px'
    })
    const flipped = await selectList(page)
    check(flipped)
    assert.ok(flipped.toolbar.top > flipped.text.bottom, JSON.stringify(flipped))
    await page.getByRole('button', { name: '添加到对话', exact: true }).click()
    assert.equal(await page.locator('.message-quote-chip').count(), 1, '相同选段仍去重')
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 文字定位验收通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px')
    console.log(JSON.stringify({ width, dark, native: forward.native, text: forward.text, toolbar: forward.toolbar }))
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
