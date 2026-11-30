/**
 * [INPUT]: 真实 Electron、生产批注浮层、设备语言和原生主题偏好写入。
 * [OUTPUT]: 验证浅色/深色/命名/系统主题、八种预设及自定义按钮色、悬停/禁用、文字对比度、十语编辑器/工具条/原生编号切换、草稿和焦点保留，保存浮层截图。
 * [POS]: 仅使用临时 profile 和固定页面；--legacy 使用 Electron 22，不替代 Win7 实机。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'
import { transformWin7Css } from '../../../scripts/win7-css-transform.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')
const { build } = createRequire(join(root, 'apps/browser-extension/package.json'))('esbuild')
const legacy = process.argv.includes('--legacy')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-annotation-theme-'))
const output = join(root, '.cache', 'browser-annotation-theme' + (legacy ? '-legacy' : ''))
mkdirSync(output, { recursive: true })
const postcss = require('postcss')
const themeRules = []
for (const file of ['packages/ui/src/styles/shadcn.css', 'packages/ui/src/styles/theme.css', 'apps/web/src/app/emboss.css']) {
  postcss.parse(readFileSync(join(root, file), 'utf8')).walkRules(rule => {
    if (rule.parent.type !== 'root') return
    const selectors = rule.selector.split(',').map(value => value.trim())
    if (!selectors.every(value => [':root', '.dark', ':root:not(.dark):not([data-theme])', ":root[data-theme='century-blue']", ":root[data-theme='textured-gray']"].includes(value) || value.startsWith('[data-accent=') || value.startsWith('.dark[data-accent=') || value.startsWith('.dark [data-accent='))) return
    const clone = rule.clone()
    clone.removeAll()
    for (const node of rule.nodes) if (node.type === 'decl' && (node.prop.startsWith('--') || node.prop === 'color-scheme')) clone.append(node.clone())
    themeRules.push(clone.toString())
  })
}
const css = themeRules.join('\n')
const themeCss = legacy ? transformWin7Css(css).css : css
await build({
  stdin: {
    contents: `
      import { app, BrowserWindow, nativeTheme } from 'electron'
      import { AnnotationSurface } from ${JSON.stringify(join(root, 'apps/desktop/src/main/browser/annotation-surface.ts'))}
      import { writePrefsPatch, readPrefs, onPrefsChanged } from ${JSON.stringify(join(root, 'apps/desktop/src/main/prefs.ts'))}
      import { installDesktopPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/index.ts'))}
      import { ${legacy ? 'platform' : 'modernPlatform'} as platform } from ${JSON.stringify(join(root, legacy ? 'apps/desktop-win7/src/adapters/platform.ts' : 'apps/desktop/src/platform/modern.ts'))}
      import { customAccentVars } from ${JSON.stringify(join(root, 'apps/web/src/shared/theme/custom-accent.ts'))}
      app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))})
      installDesktopPlatform(platform)
      app.whenReady().then(async () => {
        writePrefsPatch({ theme: 'light', accent: 'green' })
        const win = new BrowserWindow({ width: 760, height: 620, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<html lang="zh-CN"><title>批注主题验收</title><style>' + ${JSON.stringify(themeCss)} + '</style><body style="background:#09101b"></body></html>'))
        const applyAppTheme = async (prefs) => {
          const dark = nativeTheme.shouldUseDarkColors
          const variables = prefs.accent === 'custom' ? customAccentVars(prefs.customAccent, dark) : {}
          await win.webContents.executeJavaScript('('+((theme, accent, dark, variables) => {
            const root = document.documentElement
            root.classList.toggle('dark', dark)
            if (theme === 'century-blue' || theme === 'textured-gray') root.dataset.theme = theme
            else delete root.dataset.theme
            root.dataset.accent = accent
            root.removeAttribute('style')
            for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value)
          }).toString()+')('+[prefs.theme,prefs.accent,dark,variables].map(JSON.stringify).join(',')+')')
        }
        await applyAppTheme(readPrefs())
        const offPrefs = onPrefsChanged(prefs => { void applyAppTheme(prefs) })
        const updatePrefs = async patch => { const prefs = writePrefsPatch(patch); await applyAppTheme(prefs); return nativeTheme.shouldUseDarkColors }
        const surfaces = {}
        for (const kind of ['editor', 'toolbar', 'marker']) surfaces[kind] = new AnnotationSurface(win.id, kind, () => {}, () => readPrefs().locale, win.webContents)
        await surfaces.editor.show({ x: 40, y: 30, width: 336, height: 410 }, {
          text: '检查主题配色', editing: true, anchor: 'theme-test', properties: {
            tag: 'button', textEditable: true, changes: [],
            values: { text: '开始游戏', color: 'rgb(233, 252, 255)', 'background-color': 'rgba(0, 0, 0, 0)', opacity: '1', 'font-family': 'Arial', 'font-size': '14.5px', width: '156px', height: '40px' }
          }
        })
        await surfaces.toolbar.show({ x: 40, y: 450, width: 356, height: 140 }, { count: 1, error: '示例错误提示' })
        await surfaces.marker.show({ x: 390, y: 30, width: 44, height: 44 }, { number: 1 })
        globalThis.themeSmoke = { win, surfaces, updatePrefs, nativeTheme, offPrefs }
      })
    `,
    resolveDir: root, sourcefile: 'annotation-theme-main.ts', loader: 'ts',
  },
  outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs',
  target: legacy ? 'node16' : 'node22', external: ['electron'],
})
const app = await _electron.launch({
  executablePath: legacy ? createRequire(join(root, 'apps/desktop-win7/package.json'))('electron') : electronBinary(),
  args: [join(directory, 'main.cjs')], env: electronEnvironment(),
})
const read = (kind, expression) => app.evaluate(async (_electron, { kind, expression }) => {
  return globalThis.themeSmoke?.surfaces[kind].view.webContents.executeJavaScript(expression)
}, { kind, expression })
const waitFor = async (read, accept = Boolean) => {
  let value
  for (let start = Date.now(); Date.now() - start < 10000;) {
    value = await read()
    if (accept(value)) return value
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw new Error('批注主题等待超时：' + JSON.stringify(value))
}
const click = (kind, selector) => app.evaluate(async (_electron, { kind, selector }) => {
  const contents = globalThis.themeSmoke.surfaces[kind].view.webContents
  const point = await contents.executeJavaScript('(()=>{const r=document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
  for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) contents.sendInputEvent({ type, ...point, ...(type === 'mouseMove' ? {} : { button: 'left', clickCount: 1 }) })
}, { kind, selector })
const styles = kind => read(kind, `(()=>{
  const selectors = ${JSON.stringify(['.shell', '.save.primary', 'textarea', 'textarea::placeholder', '.property-heading', '.property-heading code', '.property-label', '.property-control input', '.property-control select', '.property-control select option', '.property-unit', '.property-cancel', '#delete', '#properties-unavailable', '#count', '#drag', '#send', '#confirm button', '#error', '#notice', '#toolbar-tooltip'])};
  return Object.fromEntries(selectors.map(selector=>{
    const [base,pseudo]=selector.split('::'), element=document.querySelector(base);
    if(!element)return [selector,null];
    const s=getComputedStyle(element,pseudo?'::'+pseudo:null);
    return [selector,{background:s.backgroundColor,color:s.color,scheme:s.colorScheme,opacity:s.opacity}];
  }));
})()`)
const expected = () => app.evaluate(() => globalThis.themeSmoke.win.webContents.executeJavaScript(`(()=>{
  const style=getComputedStyle(document.documentElement),context=document.createElement('canvas').getContext('2d');
  const color=name=>{context.clearRect(0,0,1,1);context.fillStyle=style.getPropertyValue(name);context.fillRect(0,0,1,1);const [r,g,b,a]=context.getImageData(0,0,1,1).data,probe=document.createElement('span');probe.style.color='rgba('+[r,g,b,a/255].join(',')+')';return probe.style.color};
  return {background:color('--popover'),primary:color('--primary'),hover:color('--primary-hover'),foreground:color('--primary-foreground'),text:color('--popover-foreground'),muted:color('--muted-foreground'),destructive:color('--destructive')};
})()`))
const rgb = color => color.match(/[\d.]+/g).slice(0, 3).map(Number)
const luminance = color => rgb(color).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0)
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05)
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => document.title === '批注主题验收')
  await waitFor(() => read('editor', 'Boolean(document.querySelector("#text"))'))
  assert.equal((await styles('editor'))['.shell'].background, 'rgb(255, 255, 255)', '首次显示的输入条即使用应用浅色主题')
  await click('editor', '#options')
  await waitFor(() => read('editor', '!document.querySelector("#editor-menu").hidden'))
  await click('editor', '[data-property="text"]')
  const { annotationCopy } = require('../src/main/browser/annotation-copy.ts')
  for (const [locale, copy] of Object.entries(annotationCopy)) {
    await app.evaluate((_electron, locale) => globalThis.themeSmoke.updatePrefs({ locale }), locale)
    for (const kind of ['editor', 'toolbar', 'marker']) {
      await waitFor(() => read(kind, 'document.documentElement.lang'), value => value === locale)
      assert.equal(await read(kind, 'document.documentElement.dir'), locale === 'ar' ? 'rtl' : 'ltr')
    }
    assert.equal(await read('toolbar', 'document.getElementById("send").textContent'), copy.send)
    assert.equal(await read('editor', 'document.querySelector("[data-property=width]").getAttribute("aria-label")'), copy.fields.width)
    assert.equal(await read('marker', 'document.getElementById("marker-number").getAttribute("aria-label")'), copy.markerNumber.replace('{{number}}', '1'))
    assert.deepEqual(await read('editor', '({open:!document.querySelector("#editor-menu").hidden,text:document.querySelector("#text").value,value:document.querySelector("[data-property=text]").value,focused:document.activeElement.dataset.property})'), { open: true, text: '检查主题配色', value: '开始游戏', focused: 'text' })
    assert.equal(await read('toolbar', '[...document.querySelectorAll("nav button")].filter(b=>b.offsetWidth).every(b=>{const r=b.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth})'), true, locale + ' 工具条按钮应可点击')
  }
  await app.evaluate(() => globalThis.themeSmoke.updatePrefs({ locale: 'zh-CN' }))
  const results = []
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray', 'system', 'light']) {
    const dark = await app.evaluate((_electron, theme) => globalThis.themeSmoke.updatePrefs({ theme }), theme)
    const palette = await expected(), background = palette.background
    const destructive = dark ? 'rgb(255, 180, 169)' : 'rgb(180, 35, 24)'
    for (const kind of ['editor', 'toolbar']) {
      const primary = kind === 'editor' ? '.save.primary' : '#send'
      const state = await waitFor(() => styles(kind), value => value['.shell'].background === background && value[primary].background === palette.primary && value[primary].scheme === (dark ? 'dark' : 'light') && (kind === 'editor' ? value['.property-cancel'].color === palette.text && value['#delete'].color === destructive : value['#drag'].color === palette.muted && value['#confirm button'].color === destructive))
      assert.equal(state[primary].color, palette.foreground, '按钮字色与应用一致')
      for (const [selector, style] of Object.entries(state)) {
        if (!style) continue
        assert.equal(style.scheme, dark ? 'dark' : 'light', theme + ' ' + selector + ' 原生控件明暗一致')
        const base = rgb(style.background).some(Boolean) && !style.background.startsWith('rgba') ? style.background : background
        assert.ok(contrast(style.color, base) >= 4.5, theme + ' ' + selector + ' 文字对比度不足：' + JSON.stringify(style))
      }
    }
    assert.deepEqual(await read('editor', '({open:!document.querySelector("#editor-menu").hidden,text:document.querySelector("#text").value,value:document.querySelector("[data-property=text]").value,focused:document.activeElement.dataset.property})'), { open: true, text: '检查主题配色', value: '开始游戏', focused: 'text' }, '切换主题不得关闭面板、丢失草稿或焦点')
    assert.equal((await styles('marker'))['.shell'].background, 'rgb(47, 147, 255)', '编号保留识别色')
    if (theme === 'light' || theme === 'dark') {
      for (const kind of ['editor', 'toolbar']) {
        const png = await app.evaluate(async (_electron, kind) => {
          const view = globalThis.themeSmoke.surfaces[kind].view
          return (await view.withFrameCapture(() => view.webContents.capturePage())).toPNG().toString('base64')
        }, kind)
        writeFileSync(join(output, theme + '-' + kind + '.png'), Buffer.from(png, 'base64'))
      }
    }
    results.push({ theme, dark })
  }
  for (const accent of ['ink', 'clay', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'custom']) {
    for (const theme of ['light', 'dark']) {
      await app.evaluate((_electron, patch) => globalThis.themeSmoke.updatePrefs(patch), { theme, accent, customAccent: '#E8C5FF' })
      const palette = await expected()
      const state = await waitFor(() => styles('editor'), value => value['.save.primary'].background === palette.primary && value['.save.primary'].color === palette.foreground)
      assert.ok(contrast(state['.save.primary'].color, state['.save.primary'].background) >= 4.5, '预设及浅色自定义按钮保持可读')
      await waitFor(() => styles('toolbar'), value => value['#send'].background === palette.primary)
      await app.evaluate(async () => {
        const contents = globalThis.themeSmoke.surfaces.editor.view.webContents
        const point = await contents.executeJavaScript('(()=>{const r=document.querySelector(".save.primary").getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
        contents.sendInputEvent({ type: 'mouseMove', ...point })
      })
      await waitFor(() => styles('editor'), value => value['.save.primary'].background === palette.hover)
      await app.evaluate(() => globalThis.themeSmoke.surfaces.editor.view.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 }))
      await waitFor(() => styles('editor'), value => value['.save.primary'].background === palette.primary)
    }
  }
  await app.evaluate(() => globalThis.themeSmoke.updatePrefs({ theme: 'light', accent: 'green' }))
  await waitFor(() => styles('editor'), value => value['.shell'].scheme === 'light')
  await app.evaluate(async () => { for (const kind of ['editor','toolbar']) await globalThis.themeSmoke.surfaces[kind].update({ busy: true }) })
  assert.equal(await read('editor', 'document.querySelector("[data-property=text]").disabled'), true)
  const palette = await expected()
  for (const kind of ['editor','toolbar']) {
    const primary = kind === 'editor' ? '.save.primary' : '#send'
    await waitFor(() => styles(kind), value => value[primary].opacity === '0.42' && value[primary].background === palette.primary)
  }
  await app.evaluate(async () => { await globalThis.themeSmoke.surfaces.editor.update({ busy: false }) })
  await click('editor', '#options')
  assert.equal((await styles('editor'))['.shell'].background, 'rgb(255, 255, 255)', '收起属性后输入条仍跟随主题')
  console.log(JSON.stringify({ ok: true, electron: await app.evaluate(() => process.versions.electron), results, output }))
} finally {
  await app.evaluate(() => {
    const state = globalThis.themeSmoke
    if (state) { state.offPrefs(); for (const surface of Object.values(state.surfaces)) surface.dispose(); state.win.destroy() }
  }).catch(() => {})
  await app.close()
}
