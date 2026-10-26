/**
 * [INPUT]: 标题栏颜色模块、窗口装配与页面主题 CSS 变量。
 * [OUTPUT]: 验证两端所有主题透明透底、符号色、主题切换与关窗清理，以及 macOS 不受影响。
 * [POS]: Windows / Linux 标题栏按钮区颜色的回归；原生合成效果仍需目标系统实测。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/titlebar-colors.ts', import.meta.url), 'utf8')
const module = { exports: {} }
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('exports', 'module', compile(source))(module.exports, module)
const { titleBarOverlayColors, TITLE_BAR_COLOR_SOURCES } = module.exports

const emboss = readFileSync(fileURLToPath(new URL('../../web/src/app/emboss.css', import.meta.url)), 'utf8')
const shadcn = readFileSync(fileURLToPath(new URL('../../../packages/ui/src/styles/shadcn.css', import.meta.url)), 'utf8')

function themeBlock(name) {
  const match = emboss.match(new RegExp(`:root\\[data-theme='${name}'\\] \\{([\\s\\S]*?)\\n\\}`))
  assert.ok(match, `${name} theme block`)
  return match[1]
}

function cssValue(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('every theme exposes the actual page background, including wallpaper on light and dark themes', () => {
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray', 'system', undefined, 'nope']) {
    for (const dark of [false, true]) {
      const colors = titleBarOverlayColors(theme, dark)
      assert.equal(colors.color, '#00000000', `${theme}, OS dark=${dark}: never cover grain or wallpaper with a solid approximation`)
      assert.match(colors.symbolColor, /^#[0-9a-f]{6}$/)
    }
  }
})

test('named themes keep their own symbol colors, and only system or unknown themes follow the OS', () => {
  const symbols = { light: '#0a0a0a', dark: '#fafafa', 'century-blue': '#303339', 'textured-gray': '#e2e5e8' }
  for (const [theme, symbolColor] of Object.entries(symbols)) {
    for (const dark of [false, true]) {
      assert.deepEqual(titleBarOverlayColors(theme, dark), { color: '#00000000', symbolColor })
    }
  }
  for (const theme of ['system', undefined, 'nope']) {
    for (const dark of [false, true]) {
      assert.deepEqual(titleBarOverlayColors(theme, dark), titleBarOverlayColors(dark ? 'dark' : 'light', dark))
    }
  }
})

test('symbol colors stay tied to the CSS ink values, not the background or grain', () => {
  for (const name of ['century-blue', 'textured-gray']) {
    assert.match(themeBlock(name), new RegExp(`--emboss-ink:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES[name].ink)};`))
  }
  assert.match(shadcn, new RegExp(`--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.light.ink)};`))
  assert.match(shadcn, new RegExp(`\\.dark \\{[\\s\\S]*--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.dark.ink)};`))
})

for (const platform of ['win32', 'linux', 'darwin']) {
  test(`${platform} window creation, theme changes and cleanup preserve the correct overlay`, () => {
    const index = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
    const variable = name => index.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(value => value.name.getText(index) === name))
    const factory = index.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createWindow')
    assert.ok(factory)
    const nativeTheme = new EventEmitter()
    nativeTheme.shouldUseDarkColors = true
    let prefs = { theme: 'light' }
    const listeners = new Set()
    class Window extends EventEmitter {
      static getFocusedWindow() { return null }
      constructor(options) { super(); this.options = options; this.colors = [] }
      isDestroyed() { return false }
      setTitleBarOverlay(colors) { this.colors.push(colors) }
      setMenuBarVisibility() {}
    }
    const dependencies = {
      process: { platform }, titleBarOverlayColors, nativeTheme,
      readPrefs: () => prefs, onPrefsChanged: listener => { listeners.add(listener); return () => listeners.delete(listener) },
      currentAccount: () => null, BrowserWindow: Window,
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) },
      productName: () => 'MonkeyAI', resolveLocale: () => 'en', app: { getLocale: () => 'en' },
      join: (...parts) => parts.join('/'), resourcesDir: '/resources', DESKTOP_TITLEBAR_HEIGHT: 32,
    }
    const code = ['THEMED_TITLE_BAR', 'titleBarColors', 'DEVICE_WINDOW_OFFSET'].map(name => {
      const declaration = variable(name)
      assert.ok(declaration, name)
      return declaration.getText(index)
    }).join('\n') + '\n' + factory.getText(index)
    const createWindow = new Function(...Object.keys(dependencies), 'let mainWindow = null, mainWorkbench = null;\n' + compile(code) + '\nreturn createWindow;')(...Object.values(dependencies))
    const win = createWindow(undefined, true)
    if (platform === 'darwin') {
      assert.equal(win.options.titleBarOverlay, true)
      assert.equal(listeners.size, 0)
      assert.equal(nativeTheme.listenerCount('updated'), 0)
      return
    }
    assert.deepEqual(win.options.titleBarOverlay, { ...titleBarOverlayColors(prefs.theme, true), height: 32 })
    for (const theme of ['century-blue', 'light', 'textured-gray', 'dark', 'system']) {
      prefs = { theme }
      for (const listener of listeners) listener(prefs, { theme })
      assert.deepEqual(win.colors.at(-1), titleBarOverlayColors(theme, true))
      assert.equal(win.colors.at(-1).color, '#00000000')
    }
    nativeTheme.shouldUseDarkColors = false
    nativeTheme.emit('updated')
    assert.deepEqual(win.colors.at(-1), titleBarOverlayColors('system', false))
    const count = win.colors.length
    for (const patch of [{ locale: 'en-US' }, { customBackground: { dataUrl: 'data:image/png;base64,wallpaper' } }, { customBackground: null }]) {
      for (const listener of listeners) listener(prefs, patch)
    }
    assert.equal(win.colors.length, count, 'wallpaper changes need no native repaint when the overlay is already transparent')
    win.emit('closed')
    assert.equal(listeners.size, 0)
    assert.equal(nativeTheme.listenerCount('updated'), 0)
  })
}
