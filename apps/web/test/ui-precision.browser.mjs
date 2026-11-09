/**
 * [INPUT]: 真实页面与生产样式、本机 Electron、隔离数据及 Vite 预览。
 * [OUTPUT]: 复核四主题、六档应用缩放及四档模拟设备缩放下的比例、工具可达、页头对齐、冰川蓝画布与外壳分层和输入框展开；截图及报告写临时目录。
 * [POS]: node apps/web/test/ui-precision.browser.mjs；本机模拟不代替反馈设备实机验收，不连接真实账号或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { electronBinary, electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-ui-precision-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
const reports = []
const failures = []
console.log('界面缩放回归产物：' + output)
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  for (const deviceScale of [1, 1.25, 1.5, 2]) {
    const main = join(output, 'electron-' + deviceScale + '.cjs')
    writeFileSync(main, `const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, 'profile-' + deviceScale))});
app.whenReady().then(() => { app.dock?.hide(); const win = new BrowserWindow({ show: false, width: 960, height: 600, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }); win.loadURL('about:blank'); });`)
    const app = await _electron.launch({ executablePath: electronBinary(), args: [main], env: electronEnvironment(), timeout: 30000 })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(15000)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      // macOS 会忽略原生缩放启动参数；用 CDP 模拟并断言实际 DPR，防止重复跑了四次 1 倍缩放。
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: deviceScale, mobile: false })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
      for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const scale of [85, 90, 95, 100, 110, 120]) {
        const name = theme + '-device' + deviceScale + '-ui' + scale
        try {
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 600))
          await page.goto(new URL('test/session-controls-preview.html?scene=design-session&sidebar&background&theme=' + theme, url).href)
          // Chromium 按来源保存缩放；首次从 about:blank 导航会恢复该来源的默认值。
          await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), scale / 100)
          await page.waitForFunction(expected => Math.abs(devicePixelRatio - expected) < 0.001, deviceScale * scale / 100)
          await page.locator('.design-canvas-global-toolbar').waitFor()
          const layout = await page.evaluate(() => {
            const rect = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
            const canvas = document.querySelector('.session-workspace-tools')
            const chat = document.querySelector('.session-workspace-chat')
            const toolbar = document.querySelector('.design-canvas-global-toolbar')
            const grip = rect(document.querySelector('.workspace-chat-dock'))
            const close = rect([...chat.querySelectorAll('button')].find(e => e.getAttribute('aria-label') === '收起对话'))
            return { canvas: rect(canvas), chat: rect(chat), toolbar: rect(toolbar), direction: getComputedStyle(document.querySelector('.session-workspace')).flexDirection, gripCenter: grip.y + grip.height / 2, closeCenter: close.y + close.height / 2, buttons: [...toolbar.querySelectorAll('button')].map(rect), dpr: devicePixelRatio, viewport: [innerWidth, innerHeight] }
          })
          assert.ok(Math.abs(layout.dpr - deviceScale * scale / 100) < 0.001, name + ': 设备与应用缩放必须实际生效，实际 DPR=' + layout.dpr)
          assert.ok(Math.abs(layout.gripCenter - layout.closeCenter) <= 0.75, name + ': 页头控件垂直居中')
          if (layout.direction === 'row') assert.ok(layout.canvas.width + 3 >= layout.chat.width, name + ': 画布不窄于对话')
          else assert.ok(Math.abs(layout.canvas.width - layout.chat.width) <= 3, name + ': 上下布局等宽')
          for (const button of layout.buttons) {
            assert.ok(button.x >= layout.canvas.x - 1 && button.right <= layout.canvas.right + 1, name + ': 工具横向不被裁切')
            assert.ok(button.y >= layout.toolbar.y - 1 && button.bottom <= layout.toolbar.bottom + 1, name + ': 工具保持在底板内')
          }
          if (theme === 'century-blue') {
            const surfaces = await page.evaluate(() => ({
              shell: getComputedStyle(document.querySelector('.session-workspace-shell')).backgroundColor,
              canvas: getComputedStyle(document.querySelector('.design-canvas-viewport')).backgroundColor,
              paper: getComputedStyle(document.querySelector('.session-workspace-chat')).backgroundColor,
            }))
            assert.notEqual(surfaces.canvas, surfaces.shell, name + ': 画布与外壳不能同色')
            assert.notEqual(surfaces.canvas, surfaces.paper, name + ': 默认画布比对话阅读面更白')
            assert.equal(surfaces.canvas, 'rgb(255, 255, 255)', name + ': 默认画布为白色')
          }
          await page.getByRole('button', { name: '帮助指南', exact: true }).click()
          await page.getByRole('menu').waitFor()
          await page.keyboard.press('Escape')
          if (scale === 100 || scale === 120) await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
          reports.push({ name, ...layout })
        } catch (error) {
          failures.push({ name, message: error.message })
          await page.screenshot({ path: join(output, name + '-failure.png'), animations: 'disabled' }).catch(() => {})
        }
      }
      if (deviceScale === 1 || deviceScale === 2) for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
        const name = theme + '-image-device' + deviceScale
        try {
          await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.setContentSize(1280, 900); win.webContents.setZoomFactor(1); })
          await page.goto(new URL('test/canvas-toolbar-preview.html?theme=' + theme, url).href)
          const input = page.getByRole('textbox', { name: '图片生成描述' })
          await input.waitFor()
          const frame = page.locator('form.design-image-composer')
          const compact = await frame.boundingBox()
          assert.ok(compact.height <= 220, name + ': 默认图片输入面板不超过 220px')
          const draft = '保留这段长描述。'.repeat(160)
          await input.fill(draft)
          assert.ok(await input.evaluate(e => e.scrollHeight > e.clientHeight), name + ': 长描述可滚动')
          await page.getByRole('button', { name: '展开输入框', exact: true }).click()
          await page.locator('form.design-image-composer.is-expanded').waitFor()
          const expanded = await frame.boundingBox()
          assert.ok(expanded.height > compact.height, name + ': 可展开完整编辑')
          assert.equal(await input.inputValue(), draft)
          await page.getByRole('button', { name: '收起输入框', exact: true }).click()
          assert.equal(await input.inputValue(), draft)
          if (theme === 'century-blue') {
            const style = await page.locator('.design-image-composer-meta').evaluate(e => { const s = getComputedStyle(e); return { opacity: s.opacity, weight: s.fontWeight, filter: s.filter } })
            const medium = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--weight-medium').trim())
            assert.deepEqual(style, { opacity: '1', weight: medium, filter: 'none' })
          }
          await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
          reports.push({ name, compact, expanded })
        } catch (error) { failures.push({ name, message: error.message }) }
      }
      assert.deepEqual(errors, [], '预览不应有运行错误')
    } finally { await app.close() }
  }
  writeFileSync(join(output, 'report.json'), JSON.stringify({ platform: process.platform, reports, failures }, null, 2))
  assert.deepEqual(failures, [], '界面缩放回归失败，报告：' + output)
  console.log('通过 ' + reports.length + ' 组检查；报告及截图：' + output)
} finally { await server.close() }
