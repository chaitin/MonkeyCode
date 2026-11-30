/**
 * [INPUT]: 真实画布快捷键、十语词表、回环 MCP 和临时工作区中的分镜制作记录。
 * [OUTPUT]: 复验撤销和重做的两类冲突、通知语言、历史栈与落盘内容。
 * [POS]: 桌面画布历史的浏览器回归。--electron22 使用 Win7 渲染构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { chromium, _electron } from 'playwright'
import { DESIGN_CANVAS_CHANGED } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { CanvasStore } from '../../design-provider/src/canvas/store.ts'
import { DesignCanvasService } from '../../design-provider/src/canvas/service.ts'
import { UI_TOOLS, uiTools } from '../../design-provider/src/ui.ts'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const load = createRequire(import.meta.url)
const providerRequire = createRequire(new URL('../../design-provider/package.json', import.meta.url))
const { startLoopbackMcp, UiMcpEndpoint } = providerRequire('@monkeyai/capability-kit')
const legacy = process.argv.includes('--electron22')
const workspace = mkdtempSync(join(tmpdir(), 'monkeyai-history-'))
const entry = 'test/canvas-toolbar-preview.html'
const outDir = join(workspace, legacy ? 'dist-win7' : 'dist')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: legacy ? 'win7' : 'production', logLevel: 'error' }
await build({ ...config, build: { outDir, reportCompressedSize: false, cssCodeSplit: !legacy, rollupOptions: { input: join(root, entry) } } })
if (legacy) await buildWin7Css(outDir, { pages: [entry], reportFile: join(workspace, 'css.json') })

const location = { workspace, canvasId: 'storyboard' }
const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: location.canvasId } }) }
const store = new CanvasStore()
store.create(workspace, { id: location.canvasId, title: 'Storyboard' })
const canvas = new DesignCanvasService(sessions, store)
const text = (id, textRole, x) => ({
  id, type: 'text', textRole, x, y: 0, width: 240, height: 140, zIndex: 1, content: id,
  fontFamily: 'Arial', fontSize: 20, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0,
})
const script = text('script', 'script', 0), board = text('plan', 'note', 260)
const shots = [text('shot-a', 'storyboard', 520), text('shot-b', 'storyboard', 780)]
board.production = { version: 2, id: board.id, kind: 'storyboard', revision: 0, sealed: true,
  source: { nodeId: script.id, content: script.content }, targetDurationMs: 4000,
  jobs: [{ id: 'script', kind: 'script', title: 'Script', nodeId: script.id, status: 'completed', dependsOn: [], inputContent: script.content },
    ...shots.map(({ id }, index) => ({ id, kind: 'storyboard', nodeId: id, title: id, order: index + 1, durationMs: 2000, status: 'completed', dependsOn: ['script'] }))],
}
store.apply(location, { type: 'node.batch', operations: [script, board, ...shots].map(node => ({ type: 'node.create', node })) })
const persisted = () => store.get(location)
function renameShot(title) {
  const production = structuredClone(persisted().nodes.find(node => node.id === board.id).production)
  production.jobs.find(job => job.id === 'shot-b').title = title
  production.revision++
  store.apply(location, { type: 'node.update', nodeId: board.id, patch: { type: 'text', production } })
}

let commits = 0, reads = 0, delayNext
const writes = []
const handle = uiTools({ canvas, sessions, generations: { list: async () => [] }, notify(method) { if (method === DESIGN_CANVAS_CHANGED) commits++ } })
const tools = UI_TOOLS.filter(tool => ['canvas_get', 'canvas_select', 'canvas_apply'].includes(tool.name))
const endpoint = new UiMcpEndpoint({ name: 'canvas-history', version: '1', tools, call: async (name, args, context) => {
  if (name === 'canvas_get') reads++
  if (name === 'canvas_apply') {
    writes.push(args.expectedRevision)
    if (delayNext) { const wait = delayNext; delayNext = undefined; wait.started.resolve(); await wait.release.promise }
  }
  return handle(name, args, context)
} })
const provider = await startLoopbackMcp({ name: 'canvas-history', authenticate: token => token === 'preview', routes: { '/mcp': endpoint.route } })
const server = await preview({ ...config, build: { outDir }, preview: { port: 0, host: '127.0.0.1', proxy: {
  '/cap/monkeyai-design/mcp': { target: new URL(provider.url('/mcp')).origin, changeOrigin: true, rewrite: () => '/mcp',
    configure(proxy) { proxy.on('proxyReq', request => request.removeHeader('origin')) } },
} } })
let browser, electron
try {
  let page
  if (legacy) {
    const main = join(workspace, 'electron.cjs')
    writeFileSync(main, "const { app, BrowserWindow } = require('electron')\napp.setPath('userData', " + JSON.stringify(join(workspace, 'profile')) +
      ")\napp.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } }).loadURL('about:blank') })")
    const runtime = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    electron = await _electron.launch({ executablePath: runtime('electron'), args: [main], env: electronEnvironment() })
    page = await electron.firstWindow()
  } else {
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
    browser = await chromium.launch({ executablePath })
    page = await browser.newPage()
  }
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.resolvedUrls.local[0] + entry + '?kind=history')
  await page.locator('[data-canvas-node="shot-a"]').waitFor({ state: 'attached' })
  await page.evaluate(() => window.canvasHistory.removeShot())
  const view = () => page.evaluate(() => window.canvasHistory.inspect())
  const setLocale = value => page.evaluate(locale => window.canvasHistory.setLocale(locale), value)
  const notification = async (title, description) => {
    const toast = page.locator('[data-sonner-toast]').filter({ has: page.getByText(title, { exact: true }) }).filter({ has: page.getByText(description, { exact: true }) }).last()
    await toast.waitFor({ state: 'visible' })
    await toast.locator('[data-close-button]').evaluate(button => button.click())
  }
  for (const [index, { value }] of DESKTOP_LOCALES.entries()) {
    const copy = load('../src/shared/i18n/locales/' + value + '.ts').default
    await setLocale(value)
    for (const redo of [false, true]) {
      const key = redo ? ['Control+y', 'Control+Shift+z', 'Meta+Shift+z'][index % 3] : (index % 2 ? 'Meta+z' : 'Control+z')
      const before = await view()
      assert.deepEqual([before.past, before.future], redo ? [0, 1] : [1, 0])
      const priorRevision = before.canvas.revision
      const priorWrites = writes.length, priorCommits = commits, priorReads = reads
      const title = redo ? copy.canvasItem.redoFailed : copy.canvasItem.undoFailed
      renameShot('لقطة · Café ' + value + '-' + key)
      const external = persisted()
      if (!index && !redo) {
        await setLocale('ja-JP')
        const wait = { started: Promise.withResolvers(), release: Promise.withResolvers() }
        delayNext = wait
        const deadline = setTimeout(() => wait.started.reject(new Error('快捷键未发出画布请求')), 10_000)
        try {
          await page.keyboard.press(key)
          await wait.started.promise
          await setLocale(value)
        } finally {
          clearTimeout(deadline)
          wait.release.resolve()
        }
      } else await page.keyboard.press(key)
      await notification(title, copy.errors.codes.canvas_revision_conflict)
      assert.deepEqual(writes.slice(priorWrites), [priorRevision])
      assert.equal(reads, priorReads + 1)
      const refreshed = await view()
      assert.deepEqual(refreshed.canvas, external)
      assert.deepEqual([refreshed.past, refreshed.future], [before.past, before.future])

      await page.keyboard.press(key)
      await notification(title, copy.canvasItem.storyboardConflict)
      assert.deepEqual(await view(), refreshed)
      assert.deepEqual(persisted(), external)
      assert.equal(commits, priorCommits)
      assert.equal(writes.length, priorWrites + 1)

      renameShot('shot-b')
      await page.evaluate(() => window.canvasHistory.resync())
      await page.keyboard.press(key)
      await page.waitForFunction(redo => window.canvasHistory.inspect().past === (redo ? 1 : 0), redo)
      assert.equal(commits, priorCommits + 1)
      assert.equal(persisted().nodes.some(node => node.id === 'shot-a'), !redo)
      assert.deepEqual((await view()).canvas, persisted())
    }
    console.log(value, '撤销和重做均通过，执行端冲突、窗口已知冲突与恢复后的写入各已核对')
  }
  // 只有无关节点移动时，用户核对新画布后可以再次撤销，保留另一项编辑。
  const unrelated = { type: 'node.move', nodeId: script.id, x: 73, y: 29 }
  store.apply(location, unrelated)
  const lastCopy = load('../src/shared/i18n/locales/ar.ts').default
  await page.keyboard.press('Control+z')
  await notification(lastCopy.canvasItem.undoFailed, lastCopy.errors.codes.canvas_revision_conflict)
  await page.keyboard.press('Control+z')
  await page.waitForFunction(() => window.canvasHistory.inspect().past === 0)
  const restored = persisted(), moved = restored.nodes.find(node => node.id === script.id)
  assert.ok(restored.nodes.some(node => node.id === 'shot-a'))
  assert.deepEqual([moved.x, moved.y], [73, 29])
  assert.deepEqual((await view()).canvas, restored)
  assert.deepEqual(errors, [])
  console.log(legacy ? 'Electron 22' : 'Chromium', writes.length, '次提交请求，', commits, '次成功变更')
} finally {
  await electron?.close()
  await browser?.close()
  await endpoint.close()
  await provider.close()
  await server.close()
}
