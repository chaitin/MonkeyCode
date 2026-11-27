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
    await page.goto(new URL('test/markdown-code-preview.html?test&theme=' + (dark ? 'dark' : 'light'), server.resolvedUrls.local[0]).href)
    const block = name => page.locator('[data-code-case="' + name + '"]')
    const content = name => block(name).locator('[data-slot="code-block-content"]')
    await block('short').locator('[data-highlighted]').waitFor()
    assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), dark)
    await block('document').locator('.code-block-header').waitFor()
    await block('file').locator('.file-source-bar').waitFor()
    assert.equal(await block('document').locator('.source-block').count(), 0)
    assert.equal(await block('file').locator('.source-block').count(), 0)
    assert.equal(await block('short').getByRole('button', { name: '展开全部' }).count(), 0)
    for (const name of ['long', 'fallback']) {
      const area = block(name), body = content(name)
      const initial = await body.evaluate(node => node.clientHeight)
      assert.ok(initial <= 480 && initial > 400, '默认限制高度')
      await area.getByRole('button', { name: '展开全部' }).click()
      assert.ok(await body.evaluate(node => node.clientHeight > 700))
      await area.getByRole('button', { name: '收起', exact: true }).press('Enter')
      assert.ok(await body.evaluate(node => node.clientHeight <= 480))
      await area.getByRole('button', { name: '折叠代码' }).click()
      assert.equal(await body.isVisible(), false)
      await area.getByRole('button', { name: '显示代码' }).press('Enter')
      await area.getByRole('button', { name: '复制', exact: true }).click()
      assert.equal(await page.evaluate(() => document.documentElement.dataset.copiedCode), await body.textContent())
    }
    await block('changing').getByRole('button', { name: '展开全部' }).click()
    await block('changing').getByRole('button', { name: '切换为短内容' }).click()
    await block('changing').getByRole('button', { name: '收起', exact: true }).waitFor({ state: 'detached' })
    assert.ok(await content('short').evaluate(node => node.scrollWidth > node.clientWidth + 100))
    await block('short').getByRole('button', { name: '自动换行' }).press('Enter')
    assert.ok(await content('short').evaluate(node => node.scrollWidth <= node.clientWidth + 1), '换行后无需横滚')
    const file = block('file'), raw = '{"name":"notes","preview":true,"formats":["markdown","text"]}\r\n'
    assert.notEqual(await file.locator('.file-panel-source').textContent(), raw.replace('\r\n', '\n'))
    await file.getByRole('button', { name: '复制', exact: true }).click()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.copiedCode), raw)
    const download = page.waitForEvent('download')
    await block('short').getByRole('button', { name: '下载代码' }).click()
    const saved = await download
    assert.equal(saved.suggestedFilename(), 'snippet.js')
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
