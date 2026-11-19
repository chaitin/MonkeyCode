/**
 * [INPUT]: 真实创建中页面、会话页面、工作台壳、生产样式管线与本机 Chromium 或 Electron 22。
 * [OUTPUT]: 核对四主题、宽窄屏和侧栏开关下，外框、页头、阅读列、日期、气泡和输入框交接前后坐标一致；创建页头两侧圆角与外框一致；消息滚动区的可用宽度与双侧滚动条占位保持一致。
 * [POS]: 手动浏览器回归：node apps/web/test/session-creation-layout.browser.mjs [--electron22]；兼容回归不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium, _electron } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-creation-layout-'))
const legacy = process.argv.includes('--electron22')
const config = { root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error' }
const selectors = [
  '.session-workspace-chat',
  '[data-slot="page-header"]',
  '.chat-body',
  '.chat-main',
  '.chat-scroll',
  '.chat-scroll > .chat-column',
  '.message-date-separator',
  '.chat-message[data-role="user"] > .bg-primary',
  '.conversation-composer',
  '.composer-frame',
  '.composer-input',
]
let server, browser, app
try {
  let page
  if (legacy) {
    const outDir = join(output, 'dist-win7')
    const entry = join(web, 'test/session-controls-preview.ts')
    await build({ ...config, mode: 'win7', plugins: [{
      name: 'creation-layout-legacy-preview',
      transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code },
    }], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(web, 'test/session-controls-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    page = await app.firstWindow()
    console.log(JSON.stringify(await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0, strictPort: false } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '没有可用的本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
    page = await browser.newPage()
  }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const metrics = () => page.evaluate(selectors => Object.fromEntries(selectors.map(selector => {
    const node = document.querySelector(selector)
    if (!node) throw new Error('找不到布局元素：' + selector)
    const { x, y, width, height } = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    return [selector, { x, y, width, height, clientWidth: node.clientWidth, radius: style.borderTopLeftRadius, rightRadius: style.borderTopRightRadius, gutter: style.scrollbarGutter }]
  })), selectors)
  let checks = 0
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [1440, 390]) {
      for (const sidebar of [false, true]) {
        if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
        else await page.setViewportSize({ width, height: 900 })
        const name = theme + '-' + width + (sidebar ? '-sidebar' : '')
        await page.goto(new URL('/test/session-controls-preview.html?scene=session-creation&background&theme=' + theme + (sidebar ? '&sidebar' : ''), server.resolvedUrls.local[0]).href)
        await page.getByRole('status').filter({ hasText: '正在创建任务' }).waitFor()
        await page.evaluate(() => document.fonts.ready)
        const before = await metrics()
        assert.equal(await page.locator('[data-slot="page-header"] [data-slot="sidebar-trigger"]').count(), width < 768 ? 1 : 0, '创建态窄屏保留侧栏入口')
        assert.ok(parseFloat(before['.session-workspace-chat'].radius) > 0)
        for (const corner of ['radius', 'rightRadius']) {
          assert.equal(before['[data-slot="page-header"]'][corner], before['.session-workspace-chat'][corner], name + ': 创建页头继承外框圆角')
        }
        await page.screenshot({ path: join(output, name + '-creating.png'), animations: 'disabled' })
        await page.evaluate(() => window.dispatchEvent(new Event('preview:finish-session-creation')))
        await page.locator('.session-page-header').waitFor()
        const after = await metrics()
        assert.equal(await page.locator('[data-slot="page-header"] [data-slot="sidebar-trigger"]').count(), width < 768 ? 1 : 0, '正式会话沿用相同侧栏入口')
        const differences = []
        for (const selector of selectors) {
          for (const property of ['x', 'y', 'width', 'height', 'clientWidth']) {
            if (Math.abs(after[selector][property] - before[selector][property]) >= 0.02) {
              differences.push(selector + ' ' + property + ' 从 ' + before[selector][property] + ' 变为 ' + after[selector][property])
            }
          }
          assert.equal(after[selector].radius, before[selector].radius, name + ': ' + selector + ' 圆角不变')
          assert.equal(after[selector].rightRadius, before[selector].rightRadius, name + ': ' + selector + ' 右上圆角不变')
          assert.equal(after[selector].gutter, before[selector].gutter, name + ': ' + selector + ' 滚动条占位不变')
        }
        assert.deepEqual(differences, [], name + ': 交接位置与尺寸保持一致')
        await page.screenshot({ path: join(output, name + '-ready.png'), animations: 'disabled' })
        console.log(JSON.stringify({ theme, width, sidebar, result: 'passed' }))
        checks++
        await page.evaluate(() => localStorage.clear())
      }
    }
  }
  assert.deepEqual(errors, [], '浏览器不产生运行错误')
  console.log(JSON.stringify({ checks, output }))
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
