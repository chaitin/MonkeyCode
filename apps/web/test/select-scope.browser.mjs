/**
 * [INPUT]: 真实 FileSource、会话页面、输入框与生产样式，使用隔离数据和 Chromium / Electron。
 * [OUTPUT]: 验证点击及 Tab 切换后的键盘与正式应用菜单全选、原生复制、空占位、草稿隔离与输入替换，独立网页保留原生全选。
 * [POS]: node apps/web/test/select-scope.browser.mjs [--electron|--electron22]；不同内核串行运行以免竞争系统剪贴板；覆盖深浅与宽窄，不代替 Win7 真机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, preview } from 'vite'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { chromium, _electron } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-select-scope-'))
const electron22 = process.argv.includes('--electron22')
const electron = electron22 || process.argv.includes('--electron')
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
let server, browser, app, window
const errors = []
let checks = 0
const scene = (page, path) => page.goto(server.resolvedUrls.local[0] + 'test/' + path)
const assertBounded = async (page, selector) => {
  await page.waitForFunction(selector => {
    const selection = window.getSelection()
    const region = document.querySelector(selector)
    return Boolean(selection && !selection.isCollapsed && region?.contains(selection.anchorNode) && region.contains(selection.focusNode))
  }, selector)
  assert.equal(await page.locator(selector).getAttribute('data-select-scope'), 'active')
}
const copy = async page => {
  await page.keyboard.press('ControlOrMeta+c')
  return app ? app.evaluate(({ clipboard }) => clipboard.readText()) : page.evaluate(() => navigator.clipboard.readText())
}
async function selectAll(page, action) {
  if (action !== 'menu') return page.keyboard.press(action)
  // 点击实际生产模板创建的菜单项，不用测试专用事件代替菜单入口。
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu().items.flatMap(item => item.submenu?.items ?? []).find(item => item.label === '全选')
    if (!item) throw new Error('缺少正式全选菜单')
    item.click(item, BrowserWindow.getAllWindows()[0], {})
  })
}
async function tabTo(page, selector, key = 'Tab') {
  const target = page.locator(selector)
  for (let attempt = 0; attempt < 32; attempt++) {
    await page.keyboard.press(key)
    if (await target.evaluate(node => node === document.activeElement)) return
  }
  throw new Error('键盘焦点未到达目标：' + selector)
}
async function inputSelection(page, field, action) {
  await field.fill('未发送草稿，不能混入历史')
  await selectAll(page, action === 'menu' ? 'menu' : 'ControlOrMeta+a')
  await page.waitForFunction(node => node.selectionStart === 0 && node.selectionEnd === node.value.length, await field.elementHandle())
  assert.equal(await copy(page), '未发送草稿，不能混入历史')
  await page.keyboard.insertText('只替换当前输入框')
  assert.equal(await field.inputValue(), '只替换当前输入框')
  checks++
}
try {
  if (electron22) {
    const outDir = join(output, 'dist-win7')
    const entries = ['text-selection-preview.tsx', 'session-controls-preview.ts'].map(file => join(root, 'test', file))
    await build({ ...config, mode: 'win7', plugins: [{ name: 'selection-legacy', transform(code, id) { if (entries.includes(id)) return "import '../src/app/legacy';\n" + code } }], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: ['text-selection-preview.html', 'session-controls-preview.html'].map(file => join(root, 'test', file)) } } })
    await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/text-selection-preview.html', 'test/session-controls-preview.html'] })
    server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  } else {
    server = await createServer({ ...config, server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
  }
  if (electron) {
    const ts = require('typescript')
    const menuCode = ts.transpileModule(readFileSync(new URL('../../desktop/src/main/app-menu.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const main = join(output, 'electron.cjs')
    writeFileSync(main, [
      "const { app, BrowserWindow, Menu, shell, webContents } = require('electron');",
      "app.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ");",
      // 仅替换与全选无关的偏好和品牌依赖，菜单模板与点击回调使用生产源码。
      "const menuModule = { exports: {} };",
      "new Function('require', 'exports', 'module', " + JSON.stringify(menuCode) + ")(id => ({ electron: { Menu, shell, webContents }, './locale': { productName: () => '验收应用' }, './prefs': { readPrefs: () => ({}), writePrefsPatch: () => {} }, '@monkeyai/host-bridge': { DEFAULT_UI_SCALE: 100, stepUiScale: () => 100 } })[id], menuModule.exports, menuModule);",
      "app.whenReady().then(() => { app.dock?.hide(); Menu.setApplicationMenu(Menu.buildFromTemplate(menuModule.exports.applicationMenuTemplate('zh-CN'))); new BrowserWindow({ show: false, width: 1440, height: 960, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL('about:blank'); });",
    ].join('\n'))
    const load = createRequire(new URL(electron22 ? '../../desktop-win7/package.json' : '../../desktop/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    window = await app.firstWindow()
    const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
    if (electron22) assert.match(versions.electron, /^22\./)
    console.log(JSON.stringify(versions))
  } else {
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    assert.ok(executablePath, '需要本机 Chromium')
    browser = await chromium.launch({ executablePath, headless: true })
  }
  const actions = ['ControlOrMeta+a', 'Control+a', ...(app ? ['menu'] : [])]
  for (const dark of [false, true]) for (const width of [1440, 390]) {
    const context = app ? app.context() : await browser.newContext({ viewport: { width, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = app ? window : await context.newPage()
    if (app) await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 960), width)
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    const suffix = dark ? '&dark' : ''
    await scene(page, 'text-selection-preview.html?fixture' + suffix)
    const body = '[data-select-fixture="preview"] .file-panel-body'
    const source = page.locator(body + ' .file-panel-source')
    // 原生复制不保留 pre 末尾的布局换行；这里只核对范围。
    const text = (await source.textContent()).replace(/\n$/, '')
    const search = page.getByRole('textbox', { name: '搜索文件', exact: true })
    const composer = page.getByRole('textbox', { name: '对话输入', exact: true })
    const focusActions = app ? ['menu', ...actions.filter(action => action !== 'menu')] : actions
    for (const action of focusActions) {
      await page.locator('[data-select-fixture="chat"] .chat-scroll p').click()
      await tabTo(page, body + ' .file-source-scroll')
      // 只通过真实 Tab 切换到文件，不点击正文或调用 focus() 补救。
      await selectAll(page, action)
      await assertBounded(page, body)
      assert.equal(await copy(page), text, 'Tab 聚焦文件后，菜单和快捷键不再选回对话')
      checks++
      await tabTo(page, '[data-select-fixture="preview"] input', 'Shift+Tab')
      await inputSelection(page, search, action)
      await tabTo(page, '[data-select-fixture="chat"] textarea', 'Shift+Tab')
      await inputSelection(page, composer, action)
    }
    for (const action of actions) {
      for (const field of [search, composer]) {
        await inputSelection(page, field, action)
        await source.click()
        await selectAll(page, action)
        await assertBounded(page, body)
        assert.equal(await copy(page), text, '文件复制只有正文，不含标题、行号、搜索或草稿')
        const inputRange = await field.evaluate(node => [node.selectionStart, node.selectionEnd])
        assert.equal(inputRange[0], inputRange[1], '区域外输入选区已收起')
        checks++
      }
      await search.fill('')
      await composer.fill('')
      await source.click()
      await selectAll(page, action)
      await assertBounded(page, body)
      assert.equal(await copy(page), text, '空搜索和聊天占位不进入正文选区')
      checks++
    }
    await page.screenshot({ path: join(output, 'file-' + (dark ? 'dark-' : 'light-') + width + '.png') })

    await scene(page, 'session-controls-preview.html?scene=session&select-scope' + (dark ? '&theme=dark' : '&theme=light'))
    const history = '.chat-scroll'
    const user = page.locator(history + ' [data-role="user"] .select-text').first()
    const assistant = page.locator(history + ' [data-role="assistant"] .markdown p').first()
    await assistant.waitFor()
    const userText = await user.innerText()
    const assistantText = await assistant.innerText()
    const draft = page.locator('textarea.composer-input')
    for (const action of actions) {
      await inputSelection(page, draft, action)
      for (const empty of [false, true]) {
        await draft.fill(empty ? '' : '未发送草稿，不能混入历史')
        await user.click()
        await selectAll(page, action)
        await assertBounded(page, history)
        const copied = await copy(page)
        assert.ok(copied.includes(userText), '包含用户历史正文')
        assert.ok(copied.includes(assistantText), '包含助手历史正文')
        assert.equal(copied.includes('未发送草稿'), false, '不包含未发送草稿')
        assert.equal(copied.includes('描述任务'), false, '不包含输入框占位文字')
        const selected = await draft.evaluate(node => node.selectionStart !== node.selectionEnd)
        assert.equal(selected, false, '历史全选不在草稿里留下选区')
        checks++
      }
    }
    await page.screenshot({ path: join(output, 'history-' + (dark ? 'dark-' : 'light-') + width + '.png') })
    if (!app) await context.close()
  }
  if (app) {
    // 没有安装正文范围处理的独立网页，菜单仍应执行原生全选。
    await window.goto('data:text/html;charset=utf-8,<p>独立网页原生全选</p>')
    await window.locator('p').click()
    await selectAll(window, 'menu')
    await window.waitForFunction(() => window.getSelection()?.toString() === '独立网页原生全选')
    assert.equal(await copy(window), '独立网页原生全选')
    checks++
  }
  assert.deepEqual(errors, [], '真实组件没有运行错误')
  console.log((electron22 ? 'Electron 22' : app ? 'Electron' : 'Chromium') + ' 全选回归通过：' + checks + ' 项检查；记录：' + output)
} catch (error) {
  for (const context of app ? [app.context()] : browser?.contexts() ?? []) for (const page of context.pages()) {
    await page.screenshot({ path: join(output, 'failure.png') })
  }
  console.error('验收失败记录：' + output)
  throw error
} finally {
  await app?.close()
  await browser?.close()
  if (server?.close) await server.close()
  else if (server) await new Promise(resolve => server.httpServer.close(resolve))
}
