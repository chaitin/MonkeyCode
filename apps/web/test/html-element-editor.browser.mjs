/**
 * [INPUT]: 真实 HTML 层编辑器、生产样式与本机 Chromium，持久化调用使用隔离替身。
 * [OUTPUT]: 验证文字、图片、背景、容器参数在保存前即时生效，以及取消恢复和真实下拉交互。
 * [POS]: node apps/web/test/html-element-editor.browser.mjs；不连接账号或修改真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-html-editor-'))
const source = '<!doctype html><html><body><section id="layout" style="padding:20px;background:#eee"><h1 id="title">即时预览</h1><img id="image" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2280%22%3E%3Crect width=%22120%22 height=%2280%22 fill=%22orange%22/%3E%3C/svg%3E" style="width:120px;height:80px;object-fit:cover"><div id="background" style="width:120px;height:80px;background-image:linear-gradient(red,blue);background-size:cover">背景</div></section></body></html>'
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { HtmlElementEditor } from '/src/features/design-canvas/HtmlElementEditor.tsx';
import '/src/app/styles.css';
import '/src/features/design-canvas/design-canvas.css';
window.requests = [];
createRoot(document.getElementById('root')).render(React.createElement(HtmlElementEditor, {
  sessionId: 'preview', nodeId: 'html', content: ${JSON.stringify(source)}, rawContent: ${JSON.stringify(source)},
  frameStyle: {width:600,height:600,border:0}, onDone() {}
}));`
const mocks = `export const DESIGN_MEDIA_TIMEOUT_MS = 600000;
export const designCall = async (name, params) => { window.requests.push({name, params}); return {}; };
export const host = {kind: 'electron', listFonts: async () => []};
export const notifyError = error => { throw error; };`
const server = await createServer({
  root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'html-editor-isolated-preview', enforce: 'pre',
    resolveId(id) { if (id === '/__html_editor_entry.js' || id === '/__html_editor_mocks.js') return '\0' + id },
    load(id) { if (id === '\0/__html_editor_entry.js') return entry; if (id === '\0/__html_editor_mocks.js') return mocks },
    transform(code, id) {
      if (!id.endsWith('/features/design-canvas/HtmlElementEditor.tsx')) return
      return code.replaceAll("'@/services/design'", "'/__html_editor_mocks.js'").replaceAll("'@/services/host'", "'/__html_editor_mocks.js'").replaceAll("'@/shared/notify-error'", "'/__html_editor_mocks.js'")
    },
    configureServer(server) {
      server.middlewares.use('/__html_editor.html', async (_request, response) => {
        const html = await server.transformIndexHtml('/__html_editor.html', '<!doctype html><html><body><div id="root"></div><script type="module" src="/__html_editor_entry.js"></script></body></html>')
        response.setHeader('Content-Type', 'text/html'); response.end(html)
      })
    },
  }],
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  await page.goto(new URL('/__html_editor.html', server.resolvedUrls.local[0]).href)
  const frame = page.frameLocator('iframe')
  const panel = page.locator('.html-element-editor')
  const field = (group, name) => panel.locator('fieldset').filter({ has: page.locator('legend', { hasText: new RegExp(`^${group}$`) }) }).getByLabel(name, { exact: true })
  const computed = (id, property) => frame.locator(`#${id}`).evaluate((element, property) => getComputedStyle(element)[property], property)
  const choose = async (label, text) => {
    await panel.getByRole('combobox', { name: label, exact: true }).click()
    const option = page.locator('.canvas-select-menu[data-open]').getByRole('option', { name: text, exact: true })
    try { await option.click() }
    catch (error) {
      await page.screenshot({ path: join(output, 'menu-failure.png') })
      console.log(await option.evaluate(element => {
        const ancestors = []
        for (let current = element; current; current = current.parentElement) {
          const style = getComputedStyle(current), rect = current.getBoundingClientRect()
          ancestors.push({ tag: current.tagName, className: current.className, x: rect.x, y: rect.y, width: rect.width, height: rect.height, overflow: style.overflow, position: style.position, backdropFilter: style.backdropFilter, visibility: style.visibility, visible: current.checkVisibility(), hit: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.outerHTML.slice(0, 150) })
        }
        return ancestors
      }))
      console.log(`失败截图目录：${output}`)
      throw error
    }
    await page.locator('.canvas-select-menu[data-open]').waitFor({ state: 'hidden' })
  }
  await frame.locator('#title').click()
  const header = panel.locator('header')
  const before = await panel.boundingBox()
  const handle = await header.boundingBox()
  await page.mouse.move(handle.x + 40, handle.y + 16)
  await page.mouse.down()
  await page.mouse.move(handle.x + 40 + 150, handle.y + 16 + 100, { steps: 6 })
  await page.mouse.up()
  const after = await panel.boundingBox()
  assert.equal(Math.round(after.x - before.x), 150, '标题栏拖动应实际移动属性面板')
  assert.equal(Math.round(after.y - before.y), 100)
  await frame.locator('#title').click()
  assert.equal(Math.round((await panel.boundingBox()).x), Math.round(after.x), '重复选择同一层保留用户拖动的位置')
  assert.equal(await page.evaluate(() => window.requests.length), 0, '拖动不触发持久化')
  await field('文字', '字号').fill('64')
  assert.equal(await computed('title', 'fontSize'), '64px')
  await panel.locator('textarea').fill('<em>内容已改变</em>')
  assert.equal(await frame.locator('#title').textContent(), '内容已改变')
  await panel.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await frame.locator('#title').textContent(), '即时预览')
  for (const [id, property] of [['image', 'objectFit'], ['background', 'backgroundSize']]) {
    await frame.locator(`#${id}`).click()
    await choose('填充方式', '完整显示')
    assert.equal(await computed(id, property), 'contain')
    await field('基础', '不透明度').fill('0.4')
    assert.equal(await computed(id, 'opacity'), '0.4')
    await panel.getByRole('button', { name: '关闭属性编辑' }).click()
    assert.equal(await computed(id, property), 'cover')
    assert.equal(await computed(id, 'opacity'), '1')
  }
  await frame.locator('#layout').click({ position: { x: 5, y: 5 } })
  await choose('类型', 'Flex')
  await choose('方向', '垂直')
  await choose('分布', '两端')
  await choose('对齐', '拉伸')
  assert.equal(await computed('layout', 'alignItems'), 'stretch', '面板下缘以外的菜单项也应能点击')
  await choose('对齐', '居中')
  await choose('边框样式', '虚线')
  await field('布局', '间距').fill('25')
  assert.equal(await computed('layout', 'display'), 'flex')
  assert.equal(await computed('layout', 'flexDirection'), 'column')
  assert.equal(await computed('layout', 'gap'), '25px')
  assert.equal(await computed('layout', 'justifyContent'), 'space-between')
  assert.equal(await computed('layout', 'alignItems'), 'center')
  assert.equal(await computed('layout', 'borderStyle'), 'dashed')
  assert.equal(await page.evaluate(() => window.requests.length), 0, '保存前不能持久化')
  await page.screenshot({ path: join(output, 'preview.png') })
  await panel.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => window.requests.length === 1)
  await panel.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await computed('layout', 'display'), 'flex', '保存后取消保留已提交样式')
  assert.deepEqual(errors, [])
  console.log(`HTML 文字、图片、背景、容器即时预览与保存/取消通过；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
