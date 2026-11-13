/**
 * [INPUT]: 真实 Markdown、主题 Provider、文件引用和生产 CSS。
 * [OUTPUT]: 验证网页与两类文件链接保色、实际底色对比度、轻底色、普通代码不变及点击和键盘，覆盖四主题和宽窄屏。
 * [POS]: node apps/web/test/accent-links.browser.mjs [--electron22]；使用隔离夹具，不连接账号，不代替 Win7 真机。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-accent-links-'))
const legacy = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
const errors = [], external = []
let server, browser, app, window
console.log('链接配色验收记录：' + output)
function contrast(left, right) {
  const luminance = rgb => rgb.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
  const a = luminance(left), b = luminance(right)
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
}
try {
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    const entry = join(root, 'test/text-selection-preview.tsx')
    await build({ ...config, mode: 'win7', plugins: [{
      name: 'accent-links-legacy',
      transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code },
    }], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/text-selection-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/text-selection-preview.html'] })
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
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1200, 390]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' })
    await context.route('**/*', route => {
      const url = route.request().url()
      if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
      return route.continue()
    })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 800), width)
    else page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    const url = new URL('test/text-selection-preview.html', server.resolvedUrls.local[0])
    url.search = new URLSearchParams({ 'accent-links': '', theme, color: '#D9C7F5' })
    await page.goto(url.href)
    const files = page.locator('button.markdown-file-reference')
    await files.nth(1).waitFor()
    for (const color of ['#D9C7F5', '#C6DBFE', '#EFEFD1']) {
      // 通过夹具事件更新真实偏好仓库，兼容构建不依赖开发服务器的模块路径。
      await page.evaluate(color => {
        window.dispatchEvent(new CustomEvent('preview:accent-color', { detail: color }))
      }, color)
      await page.waitForFunction(color => document.documentElement.style.getPropertyValue('--primary') === color.toLowerCase(), color)
      const fill = 'rgb(' + [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16)).join(', ') + ')'
      await page.waitForFunction(fill => getComputedStyle(document.querySelector('[data-accent-fill]')).backgroundColor === fill, fill)
      const colors = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d')
        const rgba = value => {
          ctx.clearRect(0, 0, 1, 1)
          ctx.fillStyle = value
          ctx.fillRect(0, 0, 1, 1)
          return [...ctx.getImageData(0, 0, 1, 1).data]
        }
        const style = document.documentElement.style
        const codes = [...document.querySelectorAll('button.markdown-file-reference > code.inline-code')]
        const ordinary = [...document.querySelectorAll('.inline-code')].find(node => !node.closest('.markdown-file-reference'))
        return {
          text: rgba(style.getPropertyValue('--primary-text')),
          fill: rgba(getComputedStyle(document.querySelector('[data-accent-fill]')).backgroundColor),
          background: rgba(getComputedStyle(document.querySelector('[data-accent-preview]')).backgroundColor),
          web: rgba(getComputedStyle(document.querySelector('.markdown a[href]')).color),
          files: codes.map(node => ({ text: rgba(getComputedStyle(node).color), background: rgba(getComputedStyle(node).backgroundColor) })),
          ordinary: rgba(getComputedStyle(ordinary).backgroundColor),
        }
      })
      assert.equal(colors.files.length, 2, '自动识别和显式 Markdown 文件链接都使用真实代码节点')
      assert.deepEqual(colors.fill.slice(0, 3), [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16)), '按钮保留原色')
      assert.deepEqual(colors.web, colors.text, '真实网页链接使用同系可读强调色')
      for (const file of colors.files) {
        assert.deepEqual(file.text, colors.text, '真实文件链接与网页链接同色')
        const alpha = file.background[3] / 255
        assert.ok(alpha >= .05 && alpha <= .07, '文件名只铺 6% 轻量主题底色')
        assert.ok(file.background[3] < colors.ordinary[3], '文件入口比普通行内代码底色更淡')
        const background = file.background.slice(0, 3).map((value, index) => value * alpha + colors.background[index] * (1 - alpha))
        assert.ok(contrast(file.text, background) >= 4.5, theme + ' 文件文字在实际底色上仍然可读')
      }
      if (color === '#D9C7F5') {
        const file = join(output, theme + '-' + width + '.png')
        if (!app) await page.screenshot({ path: file, animations: 'disabled' })
        else writeFileSync(file, Buffer.from(await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')), 'base64'))
      }
    }
    await files.first().hover()
    assert.match(await files.first().evaluate(node => getComputedStyle(node).textDecorationLine), /underline/)
    await files.first().focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    assert.equal(await files.first().evaluate(node => getComputedStyle(node).outlineWidth), '2px', '保留键盘焦点')
    await files.first().click()
    await page.waitForFunction(() => document.documentElement.dataset.fileOpenCount === '1')
    await files.first().focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.documentElement.dataset.fileOpenCount === '2')
    assert.ok(await page.locator('[data-accent-preview]').evaluate(node => node.scrollWidth <= node.clientWidth + 1), '窄屏不横向溢出')
    if (!app) await context.close()
    else await context.unroute('**/*')
  }
  assert.deepEqual(errors, [], '真实组件无运行错误')
  assert.deepEqual(external, [], '不请求外网')
  console.log((legacy ? 'Electron 22' : 'Chromium') + ' 链接配色、实际对比度、轻底色、点击与键盘检查通过；截图：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
