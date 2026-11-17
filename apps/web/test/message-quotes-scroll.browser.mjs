/**
 * [INPUT]: 真实长回复、折叠执行过程、引用导航和 Chromium 或 Electron 22。
 * [OUTPUT]: 验证点击「跳转原文」后引用选段在可见阅读区居中，首末滚动空间不足时停在最近边界，而非消息开头；动画结束后仍保持准确，临时高亮结束只留下引用划线，取消引用立即清理，引用最终正文不展开执行过程，不添加描边或返回控件。
 * [POS]: node apps/web/test/message-quotes-scroll.browser.mjs [--electron22]；不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { build, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const { chromium, _electron } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
try {
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-quote-scroll-')), outDir = join(temporary, legacy ? 'dist-win7' : 'dist')
  await build({ ...config, mode: legacy ? 'win7' : 'production', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/message-quotes-preview.html') } } })
  if (legacy) await buildWin7Css(outDir, { reportFile: join(temporary, 'win7-css.json'), pages: ['test/message-quotes-preview.html'] })
  server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  if (legacy) {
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
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const dark of [false, true]) for (const width of [1080, 390]) for (const boundary of !dark && width === 1080 ? ['', 'start', 'end'] : ['']) {
    const page = app ? window : await browser.newPage({ viewport: { width, height: 900 } })
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
    else page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    await page.goto(server.resolvedUrls.local[0] + 'test/message-quotes-preview.html?navigation' + (dark ? '&dark' : '') + (boundary ? '&boundary=' + boundary : ''), { timeout: 60000 })
    const selected = page.locator('[data-message-id="source-a"] strong')
    await selected.hover()
    await selected.evaluate(async node => {
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }))
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
    })
    await page.getByRole('button', { name: '添加到对话', exact: true }).click()
    await page.locator('.chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight })
    await page.locator('.composer-attachments .message-quote-chip-trigger').click()
    await page.locator('.message-quote-hover[data-open]').getByRole('button', { name: '跳转原文', exact: true }).click()
    await page.locator('[data-search-match]').waitFor()
    const geometry = await page.evaluate(async () => {
      const scroller = document.querySelector('.chat-scroll')
      const row = document.querySelector('[data-message-id="source-a"]')
      const selected = row.querySelector('strong')
      let last, stable = 0
      for (let count = 0; count < 120 && stable < 15; count++) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const top = selected.getBoundingClientRect().top
        stable = last !== undefined && Math.abs(last - top) < .1 ? stable + 1 : 0
        last = top
      }
      return {
        selectedTop: selected.getBoundingClientRect().top,
        selectedHeight: selected.getBoundingClientRect().height,
        viewportTop: scroller.getBoundingClientRect().top,
        viewportHeight: scroller.getBoundingClientRect().height,
        rowTop: row.getBoundingClientRect().top,
        rangeTop: [...(CSS.highlights.get('message-quote-navigation') ?? [])][0]?.getBoundingClientRect().top,
        scrollTop: scroller.scrollTop, maxTop: scroller.scrollHeight - scroller.clientHeight,
        historyHeight: row.querySelector('.completed-reply-history-panel')?.getBoundingClientRect().height,
        historyOpen: row.querySelector('.completed-reply-history > .execution-summary')?.getAttribute('aria-expanded'),
        highlight: [...(CSS.highlights.get('message-quote-navigation') ?? [])].map(range => range.toString()).join(''),
        outline: getComputedStyle(row).outlineStyle,
        returns: document.querySelectorAll('.message-quote-return').length,
      }
    })
    if (boundary === 'start') assert.ok(geometry.scrollTop < 1, '开头空间不足时应停在顶部：' + JSON.stringify(geometry))
    else if (boundary === 'end') assert.ok(Math.abs(geometry.scrollTop - geometry.maxTop) < 1, '末尾空间不足时应停在底部：' + JSON.stringify(geometry))
    else assert.ok(Math.abs(geometry.selectedTop + geometry.selectedHeight / 2 - geometry.viewportTop - geometry.viewportHeight / 2) < 3, '必须把实际选段放在当前可见阅读区中间：' + JSON.stringify(geometry))
    assert.ok(geometry.selectedTop >= geometry.viewportTop - 1 && geometry.selectedTop + geometry.selectedHeight <= geometry.viewportTop + geometry.viewportHeight + 1, '选段必须保持可见：' + JSON.stringify(geometry))
    assert.equal(geometry.historyOpen, 'false', '引用最终正文不应打开整轮执行过程')
    assert.equal(geometry.outline, 'none')
    assert.equal(geometry.returns, 0)
    await page.waitForFunction(() => !document.querySelector('[data-search-match]') && !CSS.highlights.has('message-quote-navigation'))
    assert.equal(await page.evaluate(() => [...(CSS.highlights.get('message-quotes') ?? [])].map(range => range.toString()).join('')), '实际划线的那一段')
    await page.locator('.composer-attachments .message-quote-chip-trigger').click()
    await page.locator('.message-quote-hover[data-open]').getByRole('button', { name: '跳转原文', exact: true }).click()
    await page.locator('[data-search-match]').waitFor()
    await page.getByRole('button', { name: '移除引用', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('[data-search-match]') && !CSS.highlights.has('message-quote-navigation') && !CSS.highlights.has('message-quotes'))
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' 引用居中跳转通过：' + (dark ? '深色' : '浅色') + ' ' + width + 'px ' + (boundary === 'start' ? '开头边界' : boundary === 'end' ? '末尾边界' : '居中'))
    if (!app) await page.close()
  }
  assert.deepEqual(errors, [])
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
