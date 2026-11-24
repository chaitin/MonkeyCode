/**
 * [INPUT]: 标题栏颜色模块、共享标题栏高度、真实兼容平台与窗口装配源码、页面主题 CSS 变量。
 * [OUTPUT]: 验证原生窗口共用页面高度，保留现代透明与 Win7 实色策略、符号对比度、主题切换和关窗清理，兼顾无颗粒主题。
 * [POS]: Windows / Linux 标题栏按钮区颜色的回归；原生合成效果仍需目标系统实测。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import { hideMainWindowOnClose } from '../src/main/window-visibility.ts'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { DESKTOP_TITLEBAR_HEIGHT } from '../../../packages/host-bridge/src/index.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/titlebar-colors.ts', import.meta.url), 'utf8')
const module = { exports: {} }
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('exports', 'module', compile(source))(module.exports, module)
const { titleBarOverlayColors, TITLE_BAR_COLOR_SOURCES } = module.exports
const legacyModule = { exports: {} }
const legacySource = readFileSync(new URL('../../desktop-win7/src/adapters/platform.ts', import.meta.url), 'utf8')
new Function('require', 'exports', 'module', compile(legacySource))(name => {
  const mocks = { electron: {}, ws: { default: class {} }, '../features': { features: {} }, './fetch': {}, './protocol': {}, './frames': {} }
  if (!(name in mocks)) throw new Error('Unexpected platform dependency: ' + name)
  return mocks[name]
}, legacyModule.exports, legacyModule)
const legacyPlatform = legacyModule.exports.platform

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

test('modern hosts request a transparent native background for every theme', () => {
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray', 'system', undefined, 'nope']) {
    for (const dark of [false, true]) {
      const colors = titleBarOverlayColors(theme, dark)
      assert.equal(colors.color, '#00000000', `${theme}, OS dark=${dark}: never cover grain or wallpaper with a solid approximation`)
      assert.match(colors.symbolColor, /^#[0-9a-f]{6}$/)
    }
  }
})

test('named themes keep their own symbol colors, and only system or unknown themes follow the OS', () => {
  const symbols = { light: '#0a0a0a', dark: '#fafafa', 'century-blue': '#383838', 'textured-gray': '#e2e5e8' }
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

test('Win7 uses an opaque theme surface with readable symbols and matching hover contrast', () => {
  const backgrounds = { light: '#fafafa', dark: '#171717', 'century-blue': '#e8ecf0', 'textured-gray': '#3a3c40' }
  assert.equal(legacyPlatform.titleBarOverlayBackground, 'opaque')
  for (const [theme, background] of Object.entries(backgrounds)) {
    for (const dark of [false, true]) {
      const colors = titleBarOverlayColors(theme, dark, legacyPlatform.titleBarOverlayBackground)
      assert.equal(colors.color, background)
      assert.match(colors.color, /^#[0-9a-f]{6}$/, '旧原生图层必须收到不透明底色')
      const channels = colors.color.slice(1).match(/../g).map(channel => parseInt(channel, 16))
      // Electron 22 的 WinFrameView 按底色亮度选择悬停反馈的黑/白色。
      // 来源：https://github.com/electron/electron/blob/v22.3.27/shell/browser/ui/views/win_frame_view.cc#L42-L51
      const hoverIsWhite = channels[0] * .25 + channels[1] * .625 + channels[2] * .125 <= 128
      assert.equal(hoverIsWhite, theme === 'dark' || theme === 'textured-gray')
    }
  }
  for (const dark of [false, true]) {
    assert.deepEqual(titleBarOverlayColors('system', dark, 'opaque'), titleBarOverlayColors(dark ? 'dark' : 'light', dark, 'opaque'))
  }
})

test('native color sources stay tied to the CSS surface, ink and grain', () => {
  for (const name of ['century-blue', 'textured-gray']) {
    assert.match(themeBlock(name), new RegExp(`--emboss-ink:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES[name].ink)};`))
    assert.match(themeBlock(name), new RegExp(`--emboss-surface:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES[name].surface)};`))
    const grain = TITLE_BAR_COLOR_SOURCES[name].grainOpacity
    if (grain === null) assert.match(themeBlock(name), /--emboss-grain:\s*none;/)
    else assert.ok(themeBlock(name).includes(`opacity='${grain}'`))
  }
  assert.match(shadcn, new RegExp(`--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.light.ink)};`))
  assert.match(shadcn, new RegExp(`\\.dark \\{[\\s\\S]*--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.dark.ink)};`))
  assert.match(shadcn, new RegExp(`--sidebar:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.light.surface)};`))
  assert.match(shadcn, new RegExp(`\\.dark \\{[\\s\\S]*--sidebar:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.dark.surface)};`))
})

for (const [platform, adapter] of [['win32', {}], ['win32', legacyPlatform], ['linux', {}], ['darwin', {}]]) {
  test(`${platform}/${adapter.titleBarOverlayBackground ?? 'transparent'} window creation, theme changes and cleanup preserve the correct overlay`, () => {
    const index = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/app-window.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
    const variable = name => index.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(value => value.name.getText(index) === name))
    const factory = index.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createAppWindow')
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
      process: { platform }, hideMainWindowOnClose, desktopPlatform: () => adapter, titleBarOverlayColors, nativeTheme,
      readPrefs: () => prefs, onPrefsChanged: listener => { listeners.add(listener); return () => listeners.delete(listener) },
      currentAccount: () => null, BrowserWindow: Window,
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) },
      productName: () => 'MonkeyAI', resolveLocale: () => 'en', app: { getLocale: () => 'en' },
      join: (...parts) => parts.join('/'), resourcesDir: '/resources', DESKTOP_TITLEBAR_HEIGHT,
    }
    const code = ['THEMED_TITLE_BAR', 'AUXILIARY_WINDOW_OFFSET'].map(name => {
      const declaration = variable(name)
      assert.ok(declaration, name)
      return declaration.getText(index)
    }).join('\n') + '\n' + factory.getText(index)
    const createWindow = new Function(...Object.keys(dependencies), 'const exports = {};\n' + compile(code) + '\nreturn createAppWindow;')(...Object.values(dependencies))
    const win = createWindow({ title: 'MonkeyAI', quitting: () => false })
    if (platform === 'darwin') {
      assert.deepEqual(win.options.titleBarOverlay, { height: DESKTOP_TITLEBAR_HEIGHT })
      assert.equal(listeners.size, 0)
      assert.equal(nativeTheme.listenerCount('updated'), 0)
      return
    }
    assert.deepEqual(win.options.titleBarOverlay, { ...titleBarOverlayColors(prefs.theme, true, adapter.titleBarOverlayBackground), height: DESKTOP_TITLEBAR_HEIGHT })
    for (const theme of ['century-blue', 'light', 'textured-gray', 'dark', 'system']) {
      prefs = { theme }
      for (const listener of listeners) listener(prefs, { theme })
      assert.deepEqual(win.colors.at(-1), titleBarOverlayColors(theme, true, adapter.titleBarOverlayBackground))
    }
    nativeTheme.shouldUseDarkColors = false
    nativeTheme.emit('updated')
    assert.deepEqual(win.colors.at(-1), titleBarOverlayColors('system', false, adapter.titleBarOverlayBackground))
    const count = win.colors.length
    for (const patch of [{ locale: 'en-US' }, { customBackground: { dataUrl: 'data:image/png;base64,wallpaper' } }, { customBackground: null }]) {
      for (const listener of listeners) listener(prefs, patch)
    }
    assert.equal(win.colors.length, count, '背景图片不改变宿主已选定的原生绘制策略')
    win.emit('closed')
    assert.equal(listeners.size, 0)
    assert.equal(nativeTheme.listenerCount('updated'), 0)
  })
}
