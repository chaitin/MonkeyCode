/**
 * [INPUT]: 实际 Markdown、生产 CSS 和隔离文件元数据夹具。
 * [OUTPUT]: 验证临时报告悬停、单击、键盘、拖选不误开、正文复制及失败路径常显；覆盖宽窄与深浅主题。
 * [POS]: node apps/web/test/temporary-file-preview.browser.mjs；--electron22 使用兼容产物和旧内核，不代替 Win7 真机；不访问真实账号。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-temporary-report-'))
const electron22 = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
console.log('临时报告验收记录：' + output)
async function screenshot(page, file) {
  if (!app) return page.screenshot({ path: join(output, file) })
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(join(output, file), Buffer.from(png, 'base64'))
}
async function copyText(page, locator, expected) {
  // 视口底边的拖选会触发浏览器自动滚动，使量好的终点失效。
  await locator.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const positions = await locator.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height)
    const first = rects[0], last = rects[rects.length - 1]
    return { x: first.x + .5, y: first.y + first.height / 2, endX: last.right - .5, endY: last.y + last.height / 2 }
  })
  await page.mouse.move(positions.x, positions.y)
  await page.mouse.down()
  await page.mouse.move(positions.endX, positions.endY, { steps: 12 })
  await page.mouse.up()
  const selected = await page.evaluate(() => window.getSelection()?.toString())
  if (selected !== expected) {
    await screenshot(page, 'selection-failure.png')
    console.error(JSON.stringify({ output, positions, selected }))
  }
  assert.equal(selected, expected, '鼠标只选中目标文字')
  if (app) await app.evaluate(({ clipboard }) => clipboard.writeText('temporary-report-sentinel'))
  else await page.evaluate(() => navigator.clipboard.writeText('temporary-report-sentinel'))
  await page.keyboard.press('ControlOrMeta+c')
  const copied = app ? await app.evaluate(({ clipboard }) => clipboard.readText()) : await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied, expected, '原生复制完整保留目标文字')
}
try {
  if (electron22) {
    const outDir = join(output, 'dist-win7')
    const entry = join(root, 'test/text-selection-preview.tsx')
    await build({ ...config, mode: 'win7', plugins: [{
      name: 'temporary-report-legacy',
      transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code },
    }], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/text-selection-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/text-selection-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide();",
      "new BrowserWindow({ show: false, width: 1440, height: 960, useContentSize: true,",
      "webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    window.on('pageerror', error => errors.push(error.message))
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  for (const dark of [false, true]) {
    for (const width of [1440, 390]) {
      const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] })
      const page = app ? window : await context.newPage()
      if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 960), width)
      else page.on('pageerror', error => errors.push(error.message))
      page.setDefaultTimeout(15000)
      await page.goto(server.resolvedUrls.local[0] + 'test/text-selection-preview.html' + (dark ? '?dark' : ''))
      const section = page.locator('[data-temporary-reports]')
      const report = section.getByRole('button', { name: '查看文件: /tmp/pptwork/REPORT.md', exact: true })
      await report.hover()
      const style = await report.evaluate(node => ({ cursor: getComputedStyle(node).cursor, underline: getComputedStyle(node).textDecorationLine }))
      assert.equal(style.cursor, 'pointer')
      assert.ok(style.underline.includes('underline'))
      assert.match(await report.getAttribute('title'), /\/tmp\/pptwork\/REPORT.md/)
      await copyText(page, report, '查看测试报告')
      assert.equal(await page.evaluate(() => document.documentElement.dataset.temporaryReportOpened), undefined, '拖选报告标题不误开')
      await page.evaluate(() => window.getSelection()?.removeAllRanges())
      await report.click()
      await page.waitForFunction(() => document.documentElement.dataset.temporaryReportOpened?.startsWith('@temporary/'))
      assert.equal(await section.locator('[data-temporary-preview]').textContent(), '测试报告正文可以读取和复制')
      await page.evaluate(() => { delete document.documentElement.dataset.temporaryReportOpened })
      await report.focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => Boolean(document.documentElement.dataset.temporaryReportOpened))
      const failures = section.locator('.markdown-file-failure-detail')
      assert.equal(await failures.count(), 2)
      assert.match(await failures.nth(0).textContent(), /文件不存在或已被删除.*\/tmp\/pptwork\/missing\/REPORT.md/)
      assert.match(await failures.nth(1).textContent(), /工作区之外.*\/outside\/private\/REPORT.md/)
      await copyText(page, failures.first().locator('code'), '/tmp/pptwork/missing/REPORT.md')
      await copyText(page, section.locator('[data-temporary-preview]'), '测试报告正文可以读取和复制')
      assert.ok(!(await section.textContent()).includes('@temporary/'), '内部文件引用不进入正文显示')
      assert.ok(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 1), '窄窗路径不撑破正文')
      await screenshot(page, (dark ? 'dark' : 'light') + '-' + width + '.png')
      if (!app) await context.close()
    }
  }
  assert.deepEqual(errors, [], '真实组件无运行错误')
  console.log((electron22 ? 'Electron 22' : 'Chromium') + ' 临时报告悬停、打开、键盘、失败路径与原生复制检查通过；截图：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
