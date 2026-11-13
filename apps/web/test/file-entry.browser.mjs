/**
 * [INPUT]: 实际助手消息、ACP 接线、FileViewer 与生产样式的隔离预览。
 * [OUTPUT]: 验证两个入口、历史、设备身份、拖选、单击、键盘、输入和滚动，兼顾深浅、宽窄及 Electron 22。
 * [POS]: node apps/web/test/file-entry.browser.mjs [--electron22]；不连接真实账号或设备，不代替 Win7 真机。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-file-entry-'))
const electron22 = process.argv.includes('--electron22')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
console.log('文件入口验收记录：' + output)
async function selectText(page, locator, expected) {
  await locator.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const position = await locator.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height)
    const first = rects[0], last = rects[rects.length - 1]
    return { x: first.x + .5, y: first.y + first.height / 2, endX: last.right - .5, endY: last.y + last.height / 2 }
  })
  await page.mouse.move(position.x, position.y)
  await page.mouse.down()
  await page.mouse.move(position.endX, position.endY, { steps: 12 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), expected)
}
try {
  if (electron22) {
    const outDir = join(output, 'dist-win7')
    const entry = join(root, 'test/file-entry-preview.tsx')
    await build({ ...config, mode: 'win7', plugins: [{ name: 'file-entry-legacy', transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code } }], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/file-entry-preview.html') } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/file-entry-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
    const main = join(output, 'electron22.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      "app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1440, height: 960, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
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
  for (const remote of [false, true]) for (const dark of [false, true]) for (const width of [1440, 390]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 960 } })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 960), width)
    else page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    await page.goto(server.resolvedUrls.local[0] + 'test/file-entry-preview.html?' + (remote ? 'remote&' : '') + (dark ? 'dark' : ''))
    const tool = page.locator('[data-tool-entry]')
    const report = tool.getByRole('button', { name: '查看文件: /tmp/readme.md', exact: true })
    await report.hover()
    assert.equal(await report.evaluate(node => getComputedStyle(node).cursor), 'pointer')
    await selectText(page, report, 'readme.md')
    assert.equal(await page.evaluate(() => document.documentElement.dataset.openCount), undefined, '执行记录拖选不误开')
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await report.click()
    const pane = page.locator('[data-preview]')
    await pane.getByText('临时报告正文可以读取和复制。', { exact: true }).waitFor()
    assert.equal(await tool.getByRole('button', { name: /查看文件.*outside/ }).count(), 0)
    await report.focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.documentElement.dataset.openCount === '2')
    const workspace = tool.getByRole('button', { name: '查看文件: README.md', exact: true })
    assert.equal((await workspace.getAttribute('title')).split(String.fromCharCode(10))[0], 'README.md')
    await workspace.click()
    await pane.getByText('工作区 README 正文可以读取和复制。', { exact: true }).waitFor()
    await page.getByRole('button', { name: '发送附件', exact: true }).click()
    const attachments = page.locator('[data-attachments]')
    const first = attachments.getByRole('button', { name: '查看文件: file:///tmp/readme.md', exact: true })
    const second = attachments.getByRole('button', { name: '查看文件: file:///repo/README.md', exact: true })
    await first.waitFor()
    assert.equal(await attachments.getByRole('button', { name: '查看文件', exact: true }).count(), 0)
    await first.click()
    await pane.getByText('临时报告正文可以读取和复制。', { exact: true }).waitFor()
    await second.click()
    await pane.getByText('工作区 README 正文可以读取和复制。', { exact: true }).waitFor()
    await page.getByRole('button', { name: '历史重开', exact: true }).click()
    await first.waitFor()
    await second.waitFor()
    assert.equal(await first.evaluate(node => Boolean(node.closest('.completed-reply-history-panel'))), false)
    await first.focus()
    await page.keyboard.press('Enter')
    await pane.getByText('临时报告正文可以读取和复制。', { exact: true }).waitFor()
    const reads = await page.evaluate(() => JSON.parse(document.documentElement.dataset.reads))
    assert.ok(reads.length >= 3)
    assert.ok(reads.every(read => read.sessionId === 'source'))
    if (remote) assert.ok(reads.every(read => read.machineId === 'cccccccc-cccc-cccc-cccc-cccccccccccc'))
    await page.getByRole('textbox', { name: '兼容输入' }).fill('旧内核输入正常')
    assert.equal(await page.getByRole('textbox', { name: '兼容输入' }).inputValue(), '旧内核输入正常')
    await pane.locator('.file-panel-body').hover()
    await page.mouse.wheel(0, 300)
    await page.waitForFunction(() => document.querySelector('[data-preview] .file-panel-body').scrollTop > 0)
    if (remote) {
      const file = join(output, (dark ? 'dark-' : 'light-') + width + '.png')
      if (!app) await page.screenshot({ path: file })
      else {
        const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
        writeFileSync(file, Buffer.from(png, 'base64'))
      }
    }
    const beforeDelete = await page.evaluate(() => document.documentElement.dataset.openCount)
    await page.getByRole('button', { name: '删除临时文件', exact: true }).click()
    await first.click()
    await attachments.locator('.markdown-file-failure-detail').getByText(/文件不存在或已被删除/).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.openCount), beforeDelete)
    await page.getByRole('button', { name: '断开连接', exact: true }).click()
    await attachments.locator('button[data-file-status="unavailable"]').last().click()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.openCount), beforeDelete, '断线不按旧验证打开')
    assert.ok(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth + 1), '窄窗不被路径撑破')
    if (!app) await context.close()
  }
  assert.deepEqual(errors, [])
  console.log((electron22 ? 'Electron 22' : 'Chromium') + ' 两个入口、本机/远程读取、历史、拖选、键盘、删除与断线检查通过；记录：' + output)
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
