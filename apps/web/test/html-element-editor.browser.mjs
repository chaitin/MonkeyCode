/**
 * [INPUT]: 真实 HTML 层编辑器、生产样式与本机 Chromium，持久化调用使用隔离替身。
 * [OUTPUT]: 验证十语切换时的选区、物理间距与作品写回，以及预览、取消、主题和顶层下拉。
 * [POS]: node apps/web/test/html-element-editor.browser.mjs；不连接账号或修改真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-html-editor-'))
const source = '<!doctype html><html lang="zh-CN" dir="ltr"><body><section id="layout" style="padding:20px;background:#eee"><h1 id="title">即时预览</h1><p id="paragraph" style="color:#c44c2b;font-size:32px">让设计回归内容</p><img id="image" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2280%22%3E%3Crect width=%22120%22 height=%2280%22 fill=%22orange%22/%3E%3C/svg%3E" style="width:120px;height:80px;object-fit:cover"><div id="background" style="width:120px;height:80px;background-image:linear-gradient(red,blue);background-size:cover">背景</div></section></body></html>'
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { HtmlElementEditor } from '/src/features/design-canvas/HtmlElementEditor.tsx';
import { initI18n, setLocale } from '/src/shared/i18n/index.ts';
import '/src/app/styles.css';
import '/src/features/design-canvas/design-canvas.css';
import '/src/app/emboss.css';
import { ThemeProvider } from '/src/shared/theme/ThemeProvider.tsx';
import { usePrefs } from '/src/shared/prefs/store.ts';
usePrefs.setState({ theme: new URLSearchParams(location.search).get('theme') || 'light' });
await initI18n('zh-CN');
window.setEditorLocale = setLocale;
document.body.style.background = 'var(--emboss-surface, var(--background))';
window.requests = [];
const storedSource = location.search === '?document' && sessionStorage.getItem('test-html-document');
const documentSource = storedSource || ${JSON.stringify(source)};
createRoot(document.getElementById('root')).render(React.createElement(ThemeProvider, null, React.createElement(HtmlElementEditor, {
  sessionId: 'preview', nodeId: 'html', content: documentSource, rawContent: documentSource,
  frameStyle: {width:600,height:600,border:0}, onDone() {}
})));`
const mocks = `export const DESIGN_MEDIA_TIMEOUT_MS = 600000;
export const designCall = async (name, params) => { window.requests.push({name, params});
  if (name === 'canvas_update_html' && location.search === '?document') sessionStorage.setItem('test-html-document', params.content);
  return {}; };
export const host = {kind: 'electron', listFonts: async () => []};
export const windowTarget = () => undefined;
export const notifyError = error => { throw error; };`
const server = await createServer({
  root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, watch: null },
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
    const popup = await page.locator('.canvas-select-menu[data-open]').elementHandle()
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
    await popup.waitForElementState('hidden')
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
  await panel.getByRole('button', { name: '文字色', exact: true }).click()
  const colorPanel = page.locator('.color-field-panel:not([inert])')
  const colorHex = colorPanel.locator('input[type="text"]').first()
  await colorHex.fill('123456'); await colorHex.press('Enter')
  assert.equal(await computed('title', 'color'), 'rgb(18, 52, 86)', '共享调色盘即时预览')
  assert.equal(await colorPanel.evaluate(element => element.closest('.html-element-editor')?.matches(':popover-open')), true, '调色盘必须留在原生顶层内')
  const colorBounds = await colorPanel.boundingBox()
  assert.ok(colorBounds.x >= 0 && colorBounds.y >= 0 && colorBounds.x + colorBounds.width <= 1440 && colorBounds.y + colorBounds.height <= 1000, '顶层调色盘正确定位且不被属性面板裁切')
  await page.waitForFunction(() => {
    const panel = document.querySelector('.color-field-panel:not([inert])')
    const area = panel?.querySelector('[aria-roledescription="2D slider"]')?.closest('.touch-none')
    if (!panel || !area) return false
    const box = area.getBoundingClientRect(), outer = panel.getBoundingClientRect()
    return Math.abs(box.y - outer.y - 12) < 1 && Math.abs(box.width - outer.width + 24) < 1 && Math.abs(box.height - 160) < 1
  })
  assert.equal(await colorHex.evaluate(input => getComputedStyle(input).paddingLeft), '24px', '属性面板输入规则不能压掉色号前缀间距')
  const measureColor = async name => {
    const layout = await colorPanel.evaluate(panel => {
      const area = panel.querySelector('.color-picker-area')?.getBoundingClientRect()
      const hex = panel.querySelector('input[type="text"]')?.getBoundingClientRect()
      const presets = [...panel.querySelectorAll('[data-color-picker-preset]')].map(item => item.getBoundingClientRect())
      const box = panel.getBoundingClientRect()
      return { width: box.width, area: area?.width ?? 0, hex: hex?.width ?? 0, presets: presets.length, clipped: presets.some(item => item.left < box.left - 1 || item.right > box.right + 1 || item.bottom > box.bottom + 1) }
    })
    assert.ok(layout.width >= 280 && layout.area >= layout.width - 28 && layout.hex >= 80 && layout.presets === 8 && !layout.clipped, `${name}调色盘被父级样式挤坏：${JSON.stringify(layout)}`)
  }
  await measureColor('文字')
  await page.screenshot({ path: join(output, 'color-picker-top-layer.png'), animations: 'disabled' })
  await colorHex.press('Escape')
  for (const name of ['背景色', '边框颜色']) {
    await panel.getByRole('button', { name, exact: true }).click()
    await colorPanel.waitFor()
    await page.waitForFunction(() => {
      const panel = document.querySelector('.color-field-panel:not([inert])')
      const area = panel?.querySelector('.color-picker-area')
      if (!area) return false
      const box = area.getBoundingClientRect(), outer = panel.getBoundingClientRect()
      return Math.abs(box.width - outer.width + 24) < 1 && Math.abs(box.height - 160) < 1
    })
    await measureColor(name)
    await page.screenshot({ path: join(output, `color-${name}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
  }
  await page.waitForFunction(() => document.querySelector('[data-color-picker-trigger][aria-label="文字色"]')?.getAttribute('aria-expanded') === 'false')
  assert.equal(await panel.isVisible(), true, 'Escape 只关闭调色盘')
  assert.equal(await page.evaluate(() => window.requests.length), 0, '选色不提前持久化')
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
  await choose('分布', '两端对齐')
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
  const css = readFileSync(join(web, 'src/app/emboss.css'), 'utf8')
  const marker = css.indexOf('/* 属性编辑面板只让整窗浮雕')
  assert.ok(marker >= 0)
  const previousCss = css.slice(0, marker)
  const setCss = async value => {
    await page.evaluate(value => { document.querySelector('style[data-vite-dev-id$="/app/emboss.css"]').textContent = value }, value)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.evaluate(() => Promise.all(document.querySelector('.html-element-editor').getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))))
  }
  const appearance = locator => locator.evaluate(el => { const s = getComputedStyle(el); return { shadow: s.boxShadow, background: s.backgroundColor, color: s.color, radius: s.borderRadius } })
  const assertContained = async locator => {
    const box = await locator.boundingBox(), size = page.viewportSize()
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1, '面板及下拉选项不能越过窗口')
  }
  for (const theme of ['century-blue', 'textured-gray']) for (const width of [1200, 480]) {
    await page.setViewportSize({ width, height: 866 })
    await page.goto(new URL(`/__html_editor.html?theme=${theme}`, server.resolvedUrls.local[0]).href)
    await frame.locator('#paragraph').click()
    await panel.waitFor()
    await setCss(previousCss)
    const before = await panel.boundingBox()
    await setCss(css)
    assert.deepEqual(await panel.boundingBox(), before, '不能改变面板的位置和尺寸')
    await assertContained(panel)
    const panelShadow = (await appearance(panel)).shadow
    if (theme === 'century-blue') {
      assert.notEqual(panelShadow, 'none', '冰川蓝属性面板要有实线')
      assert.equal(panelShadow.split(/,(?![^()]*\))/).some(layer => {
        const lengths = [...layer.matchAll(/-?\d+(?:\.\d+)?px/g)].map(match => Number.parseFloat(match[0]))
        return lengths.length >= 3 && lengths[2] > 0
      }), false, '冰川蓝属性面板不能用模糊浮雕')
    } else assert.ok(panelShadow.includes('inset'), '整窗应保留主题浮雕边缘')
    for (const button of await panel.locator('button').all()) assert.equal((await appearance(button)).shadow, 'none', '内部按钮和下拉入口不能单独凸起')
    for (const part of await panel.locator('header,footer,fieldset').all()) assert.equal((await appearance(part)).shadow, 'none', '内部区域不叠加浮雕')
    const cancel = panel.getByRole('button', { name: '取消', exact: true })
    await page.keyboard.press('Tab'); await cancel.focus()
    assert.equal(await cancel.evaluate(el => getComputedStyle(el).outlineWidth), '2px', '键盘焦点清晰可见')
    const normal = await appearance(cancel)
    const save = panel.getByRole('button', { name: '保存', exact: true })
    assert.notEqual((await appearance(save)).background, normal.background, '保存保留实心主色')
    assert.notEqual((await appearance(panel.getByRole('button', { name: '删除组件' }))).color, normal.color, '删除保留危险提示')
    await choose('类型', 'Flex')
    await choose('方向', '垂直')
    assert.equal(await computed('paragraph', 'display'), 'flex')
    assert.equal(await computed('paragraph', 'flexDirection'), 'column')
    const align = panel.getByRole('combobox', { name: '对齐', exact: true })
    await align.click()
    const menu = page.locator('.canvas-select-menu[data-open]')
    await menu.waitFor(); await assertContained(menu)
    assert.equal(await menu.evaluate(el => el.closest('.html-element-editor')?.matches(':popover-open')), true, '下拉仍在原生顶层面板内')
    assert.equal((await appearance(align)).shadow, 'none', '展开态也保持平整')
    const popup = await menu.elementHandle()
    await menu.getByRole('option', { name: '居中', exact: true }).click()
    await popup.waitForElementState('hidden')
    assert.equal(await computed('paragraph', 'alignItems'), 'center')
    await page.mouse.move(0, 0); await cancel.evaluate(el => el.blur())
    await page.screenshot({ path: join(output, `${theme}-${width}.png`) })
    await save.click(); await page.waitForFunction(() => window.requests.length === 1)
    await cancel.click()
    assert.equal(await computed('paragraph', 'display'), 'flex', '平整按钮仍能保存')
    await frame.locator('#image').click()
    for (const name of ['消除背景', '修复', '高清放大']) {
      const button = panel.getByRole('button', { name, exact: true })
      assert.equal(await button.isDisabled(), true, '内联图片的不可用操作保持禁用')
      assert.equal((await appearance(button)).shadow, 'none')
      assert.ok(Number(await button.evaluate(el => getComputedStyle(el).opacity)) < 1)
    }
    await panel.getByRole('button', { name: '关闭属性编辑' }).click()
  }
  for (const theme of ['light', 'dark']) {
    await page.goto(new URL(`/__html_editor.html?theme=${theme}`, server.resolvedUrls.local[0]).href)
    await frame.locator('#title').click(); await panel.waitFor()
    const sample = async () => Promise.all([panel, ...await panel.locator('button').all()].map(appearance))
    await setCss(previousCss); const before = await sample()
    await setCss(css); assert.deepEqual(await sample(), before, '基础深浅主题不受影响')
  }
  await page.setViewportSize({ width: 440, height: 820 })
  await page.goto(new URL('/__html_editor.html?document', server.resolvedUrls.local[0]).href)
  await page.evaluate(() => window.setEditorLocale('ja-JP'))
  await frame.locator('#title').click()
  await field('内側の余白', '右').fill('27')
  const markup = '<strong>桜 · صباح الخير</strong>'
  const editor = panel.locator('textarea')
  await editor.fill(markup)
  await editor.evaluate(input => input.setSelectionRange(8, 10))
  const original = await editor.elementHandle()
  for (const locale of ['zh-TW', 'ko-KR', 'fr-FR', 'de-DE', 'es-419', 'ru-RU', 'en-US', 'zh-CN', 'ar']) {
    assert.equal(await page.evaluate(locale => window.setEditorLocale(locale), locale), true)
    assert.equal(await page.locator('html').getAttribute('lang'), locale)
    assert.equal(await original.evaluate(input => input === document.activeElement && input.selectionStart === 8 && input.selectionEnd === 10), true)
    assert.equal(await editor.inputValue(), markup)
    await assertContained(panel)
  }
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')
  assert.equal(await frame.locator('html').getAttribute('dir'), 'ltr')
  assert.equal(await field('الهوامش الداخلية', 'يمين').inputValue(), '27')
  assert.equal(await computed('title', 'paddingLeft'), '0px')
  assert.equal(await page.evaluate(() => window.requests.length), 0)
  await panel.getByRole('button', { name: 'حفظ', exact: true }).click()
  await page.waitForFunction(() => window.requests.length === 1)
  const saved = await page.evaluate(() => window.requests[0].params)
  assert.equal(saved.expectedContent, source)
  assert.doesNotMatch(saved.content, /data-monkeyai-/)
  await page.reload()
  assert.equal(await page.evaluate(content => new DOMParser().parseFromString(content, 'text/html').getElementById('title').innerHTML, saved.content), markup)
  assert.equal(await frame.locator('#title > strong').textContent(), '桜 · صباح الخير')
  for (const [property, value] of [['paddingRight', '27px'], ['paddingLeft', '0px']]) assert.equal(await computed('title', property), value)
  assert.equal(await frame.locator('html').getAttribute('lang'), 'zh-CN')
  assert.equal(await frame.locator('html').getAttribute('dir'), 'ltr')
  assert.deepEqual(errors, [])
  console.log(`通过：即时预览/保存/取消、双主题桌面及窄窗整窗浮雕、平整按钮、禁用/焦点/主操作、原生顶层下拉与位置保持，基础主题隔离；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
