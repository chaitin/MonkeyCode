/**
 * [INPUT]: 真实 Markdown 与生产 CSS，使用本机 Chromium 或 Electron 22。
 * [OUTPUT]: 验证短块无无效展开入口，长块及纯文本回退可展开收起，内容缩短后移除入口；保留横向滚动、复制与折叠。
 * [POS]: node apps/web/test/markdown-code.browser.mjs [--electron22]；不连接真实账号，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { chromium, _electron } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-markdown-code-'))
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
const errors = [], external = []
let server, browser, app, window
try {
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    await build({ ...config, mode: 'win7', build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/markdown-code-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/markdown-code-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1200, height: 800, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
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
  for (const dark of [false, true]) for (const width of [1200, 390]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 800 } })
    await context.route('**/*', route => {
      const url = route.request().url()
      if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
      return route.continue()
    })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 800), width)
    else page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(dark => {
      localStorage.setItem('monkeyai:theme', dark ? 'dark' : 'light')
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { document.documentElement.dataset.copiedCode = text } } })
    }, dark)
    page.setDefaultTimeout(15000)
    await page.goto(new URL('test/markdown-code-preview.html', server.resolvedUrls.local[0]).href)
    // 主题 Provider 按真实偏好初始化后，再显式切换根类以覆盖两种生产配色。
    await page.locator('[data-code-case="short"] [data-markstream-enhanced="true"]').waitFor()
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    const block = name => page.locator('[data-code-case="' + name + '"]')
    const toggles = name => block(name).locator('.code-header-actions button[aria-pressed]')
    assert.equal(await toggles('short').count(), 1, '短代码只保留正文折叠，不显示无效的高度展开按钮')
    for (const name of ['long', 'fallback']) {
      const area = block(name)
      if (name === 'long') await area.locator('[data-markstream-enhanced="true"]').waitFor()
      else await area.locator('.code-fallback-plain').waitFor()
      await page.waitForFunction(name => document.querySelectorAll('[data-code-case="' + name + '"] .code-header-actions button[aria-pressed]').length === 2, name)
      const body = area.locator('.code-block-body')
      const initial = await body.evaluate(node => node.getBoundingClientRect().height)
      assert.ok(initial <= 481 && initial > 400, name + ' 默认受高度上限约束')
      await toggles(name).last().click()
      await page.waitForFunction(name => document.querySelector('[data-code-case="' + name + '"] .code-block-body').getBoundingClientRect().height > 700, name)
      assert.equal(await toggles(name).last().getAttribute('aria-pressed'), 'true')
      await toggles(name).last().focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(name => document.querySelector('[data-code-case="' + name + '"] .code-block-body').getBoundingClientRect().height <= 481, name)
      await toggles(name).first().click()
      assert.equal(await area.locator('.code-block-body--collapsed').count(), 1, '正文折叠仍有效')
      await toggles(name).first().click()
      await area.locator('.code-header-actions button:not([aria-pressed])').click()
      await page.waitForFunction(() => document.documentElement.dataset.copiedCode?.startsWith('const value0 = '))
      await page.evaluate(() => { delete document.documentElement.dataset.copiedCode })
    }
    await toggles('changing').last().click()
    await block('changing').getByRole('button', { name: '切换为短内容' }).click()
    await page.waitForFunction(() => document.querySelectorAll('[data-code-case="changing"] .code-header-actions button[aria-pressed]').length === 1)
    const horizontal = await block('short').evaluate(node => {
      const shell = node.querySelector('diffs-container')?.shadowRoot
      return !!shell && [...shell.querySelectorAll('*')].some(element => element.scrollWidth > element.clientWidth + 100 && ['auto', 'scroll'].includes(getComputedStyle(element).overflowX))
    })
    assert.ok(horizontal, '保留代码长行横向滚动')
    assert.ok(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth + 1), '代码不撑宽页面')
    await page.getByRole('textbox', { name: '输入检查' }).fill('输入与滚动正常')
    assert.equal(await page.getByRole('textbox', { name: '输入检查' }).inputValue(), '输入与滚动正常')
    console.log((legacy ? 'Electron 22' : 'Chromium') + ' ' + (dark ? '深色' : '浅色') + ' ' + width + 'px 代码块验收通过')
    if (!app) await context.close()
    else await context.unroute('**/*')
  }
  assert.deepEqual(errors, [], '真实组件无运行错误')
  assert.deepEqual(external, [], '不请求外网')
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
