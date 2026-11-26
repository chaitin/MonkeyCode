/**
 * [INPUT]: 从 stdin 读取隔离 runtime 端点，依赖系统分配端口的 Vite、真实组件与 Chromium。
 * [OUTPUT]: 在新建终端标签上验证工作台移动、窄窗口、接管、恢复、关闭及目标上可用的 Vim/top；保存截图。
 * [POS]: Go 远程测试启动的界面探针；不替换终端服务或 xterm 的布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join, extname, resolve, sep } from 'node:path'
import { createServer as httpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { terminalBrowserHost } from './helpers/terminal-browser-host.mjs'
import { listenViteServer } from './helpers/vite-server.mjs'

const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
const line = await new Promise((resolve, reject) => { reader.once('line', resolve); reader.once('close', () => reject(new Error('missing probe configuration'))) })
reader.close()
const config = JSON.parse(line)
config.controllerPlatform = process.platform
const root = fileURLToPath(new URL('..', import.meta.url))
const legacy = process.env.MONKEYAI_TEST_TERMINAL_LEGACY === '1'
const output = fileURLToPath(new URL(`../../../.cache/terminal-probe/browser${legacy ? '-legacy' : process.env.MONKEYAI_TEST_TERMINAL_ELECTRON ? '-electron' : ''}/`, import.meta.url))
mkdirSync(output, { recursive: true })
let server, port
if (legacy) {
  const directory = join(output, 'dist-win7')
  await build({ root, mode: 'win7', configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: directory, emptyOutDir: true, cssCodeSplit: false, rollupOptions: { input: join(root, 'test/terminal-preview.html') } } })
  const savedLog = console.log
  try { console.log = (...args) => process.stderr.write(args.join(' ') + '\n'); await buildWin7Css(directory, { reportFile: join(output, 'css.json'), pages: ['test/terminal-preview.html'] }) }
  finally { console.log = savedLog }
  const native = httpServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname
    if (pathname === '/__terminal-probe-config') { response.setHeader('Content-Type', 'application/json'); response.setHeader('Cache-Control', 'no-store'); response.end(JSON.stringify(config)); return }
    const path = resolve(directory, '.' + decodeURIComponent(pathname))
    try {
      if (!path.startsWith(directory + sep) || !statSync(path).isFile()) throw new Error('not found')
      response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[extname(path)] ?? 'application/octet-stream')
      createReadStream(path).pipe(response)
    } catch { response.statusCode = 404; response.end() }
  })
  await new Promise(resolve => native.listen(0, '127.0.0.1', resolve))
  port = native.address().port
  server = { close: () => new Promise(resolve => native.close(resolve)) }
} else {
server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', plugins: [{ name: 'terminal-probe-config', configureServer(server) {
  server.middlewares.use('/__terminal-probe-config', (_request, response) => {
    response.setHeader('Content-Type', 'application/json'); response.setHeader('Cache-Control', 'no-store'); response.end(JSON.stringify(config))
  })
} }] })
port = server.port
}
const base = `http://127.0.0.1:${port}/test/terminal-preview.html`
const browser = await terminalBrowserHost(output, process.env.MONKEYAI_TEST_TERMINAL_ELECTRON, legacy)
const errors = []
let phase = 'create'
const snapshot = page => page.evaluate(() => window.terminalProbe.snapshot())
const wait = (page, field, value) => page.waitForFunction(({ field, value }) => window.terminalProbe?.snapshot()?.[field] === value, { field, value }, { timeout: 20_000 })
try {
  const firstContext = await browser.newContext({ viewport: { width: 1024, height: 720 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const first = await firstContext.newPage()
  first.on('pageerror', error => errors.push(error.message))
  await first.goto(base)
  await first.getByRole('button', { name: '新建终端', exact: true }).waitFor()
  assert.equal((await first.evaluate(() => window.terminalProbe.list())).activeCount, 0, 'mounting did not start a shell')
  await first.getByRole('button', { name: '新建终端', exact: true }).click()
  await wait(first, 'controlling', true)
  const initial = await snapshot(first), terminalId = initial.info.terminalId
  assert.equal(initial.info.slot, 1, '新建终端应位于第二个标签')
  await first.locator('.xterm-helper-textarea').focus()
  const command = config.platform === 'windows' ? `echo ${config.marker}> terminal-client.txt & echo ${config.marker}` : `echo ${config.marker} > terminal-client.txt; echo ${config.marker}`
  await first.keyboard.insertText(command)
  await first.keyboard.press('Enter')
  await first.waitForFunction(marker => window.terminalProbe.lines().some(line => line.trim() === marker), config.marker)
  await first.screenshot({ animations: 'disabled', path: join(output, 'controller.png') })

  if (browser.move) {
    phase = 'workbench-move'
    const before = await snapshot(first)
    for (const detached of [true, false]) {
      const frames = await browser.move(first, detached)
      assert.equal(frames.before, frames.after, 'moving the actual workbench keeps its main frame')
      await first.waitForTimeout(250)
      const after = await snapshot(first)
      assert.equal(after.phase, 'ready')
      assert.equal(after.controlling, true)
      assert.equal(after.info.terminalId, terminalId)
      assert.equal(after.info.controller.attachmentId, before.info.controller.attachmentId, 'moving keeps the terminal attachment and input control')
      assert.equal(after.info.controlGeneration, before.info.controlGeneration)
    }
    assert.equal((await first.evaluate(() => window.terminalProbe.list())).activeCount, 1)
  }

  if (config.vim) {
    phase = 'vim'
    await first.locator('.xterm-helper-textarea').focus()
    await first.keyboard.insertText('vim -Nu NONE -n -i NONE terminal-vim.txt')
    await first.keyboard.press('Enter')
    await first.waitForFunction(() => window.terminalProbe.buffer() === 'alternate')
    await first.keyboard.press('i')
    await first.keyboard.insertText('终端编辑🙂')
    await first.keyboard.press('Escape')
    await first.keyboard.insertText(':wq')
    await first.keyboard.press('Enter')
    await first.waitForFunction(() => window.terminalProbe.buffer() === 'normal')
    // 落盘内容由执行端的 Go 测试读取；界面回到普通屏幕后仍可继续输入。
    await first.keyboard.insertText('echo terminal-vim-done')
    await first.keyboard.press('Enter')
    await first.waitForFunction(() => window.terminalProbe.lines().some(line => line.trim() === 'terminal-vim-done'))
  }

  if (config.top) {
    phase = 'top'
    await first.locator('.xterm-helper-textarea').focus()
    await first.keyboard.insertText((config.platform === 'darwin' ? 'top -s 1' : 'top -d 1') + '; echo terminal-top-exited')
    await first.keyboard.press('Enter')
    await first.waitForFunction(() => window.terminalProbe.lines().some(line => /^\s*(Processes|Tasks):/.test(line)))
    await first.keyboard.press('q')
    await first.waitForFunction(() => window.terminalProbe.lines().some(line => line.trim() === 'terminal-top-exited'))
  }

  const secondContext = await browser.newContext({ viewport: { width: 360, height: 620 } })
  phase = 'observe'
  const second = await secondContext.newPage()
  second.on('pageerror', error => errors.push(error.message))
  await second.goto(base + '?dark')
  await second.getByRole('tab', { name: / 2$/ }).click()
  await wait(second, 'phase', 'ready')
  assert.equal((await snapshot(second)).controlling, false)
  assert.equal((await snapshot(second)).info.terminalId, terminalId)
  assert.equal((await snapshot(second)).info.cols, (await snapshot(first)).info.cols, 'observer kept the actual PTY width')
  const overflow = await second.locator('.workspace-terminal-screen').evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }))
  assert.ok(overflow.scroll > overflow.client + 200, 'narrow observer exposes the full horizontal terminal')
  await second.locator('.workspace-terminal-screen').evaluate(element => { element.scrollLeft = 400 })
  assert.ok(await second.locator('.workspace-terminal-screen').evaluate(element => element.scrollLeft > 0))
  await second.screenshot({ animations: 'disabled', path: join(output, 'narrow-observer.png') })
  phase = 'claim'
  await second.getByRole('button', { name: '接管输入', exact: true }).click()
  await wait(second, 'controlling', true); await wait(first, 'controlling', false)
  await second.waitForFunction(cols => window.terminalProbe.snapshot().info.cols < cols, initial.info.cols)
  await second.screenshot({ animations: 'disabled', path: join(output, 'narrow-controller.png') })

  phase = 'hide'
  await first.getByRole('button', { name: '隐藏面板', exact: true }).click()
  await first.getByRole('button', { name: '显示面板', exact: true }).click()
  await wait(first, 'phase', 'ready')
  assert.equal((await snapshot(first)).info.terminalId, terminalId)
  assert.equal((await first.evaluate(() => window.terminalProbe.list())).activeCount, 1)
  phase = 'reload'
  await first.reload()
  await wait(first, 'phase', 'ready')
  assert.equal((await snapshot(first)).info.terminalId, terminalId)
  assert.equal((await snapshot(first)).controlling, false)
  phase = 'close-observer'
  await second.close(); await secondContext.close()
  await first.getByRole('button', { name: '接管输入', exact: true }).click()
  await wait(first, 'controlling', true)
  phase = 'list'
  await first.getByRole('button', { name: '更多', exact: true }).click()
  await first.getByRole('menuitem', { name: '运行中的终端', exact: true }).click()
  await first.getByRole('dialog').waitFor()
  await first.getByRole('dialog').getByText('1 / 8 个终端正在使用', { exact: true }).waitFor()
  await first.screenshot({ animations: 'disabled', path: join(output, 'running-list.png') })
  await first.keyboard.press('Escape')
  await first.getByRole('dialog').waitFor({ state: 'hidden' })
  phase = 'close'
  await first.getByRole('button', { name: '关闭终端 2', exact: true }).click()
  const closeDialog = first.getByRole('dialog', { name: '关闭终端 2' })
  await closeDialog.getByRole('button', { name: '结束终端', exact: true }).click()
  await closeDialog.waitFor({ state: 'hidden' })
  await first.getByRole('button', { name: '关闭终端 2', exact: true }).waitFor({ state: 'detached' })
  assert.equal((await first.evaluate(() => window.terminalProbe.list())).activeCount, 0)
  assert.deepEqual(errors, [])
  const version = await browser.version()
  if (legacy) assert.match(version, /^108\./, 'legacy test must execute Chromium 108')
  const result = { ok: true, browser: version, legacy, terminalId, output, observerScroll: overflow, phases: ['create', 'keyboard', ...(browser.move ? ['workbench-move'] : []), ...(config.vim ? ['vim'] : []), ...(config.top ? ['top'] : []), 'observe', 'claim', 'hide', 'reload', 'list', 'close'] }
  writeFileSync(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n')
  process.stdout.write(JSON.stringify(result) + '\n')
} catch (error) {
  process.stderr.write(`Terminal UI phase: ${phase}\n${String(error)}\n`)
  for (const [i, context] of browser.contexts().entries()) for (const page of context.pages()) await page.screenshot({ path: join(output, `failure-${i}.png`) }).catch(() => {})
  throw error
} finally {
  try { await browser.close() }
  finally { await server.close() }
}
