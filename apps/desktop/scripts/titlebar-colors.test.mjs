/**
 * [INPUT]: 标题栏颜色模块、窗口装配与页面主题 CSS 变量。
 * [OUTPUT]: 验证 Windows 纯色、Linux 纹理主题透底、主题切换与关窗清理，以及 CSS 取色源。
 * [POS]: Windows / Linux 标题栏按钮区颜色的回归。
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

test('Windows named themes use their own colors, and system follows the OS', () => {
  const century = titleBarOverlayColors('century-blue', true, 'win32')
  const textured = titleBarOverlayColors('textured-gray', false, 'win32')
  const light = titleBarOverlayColors('light', true, 'win32')
  const dark = titleBarOverlayColors('dark', false, 'win32')
  assert.notDeepEqual(century, light)
  assert.notDeepEqual(textured, dark)
  assert.deepEqual(century, titleBarOverlayColors('century-blue', false, 'win32'))
  assert.deepEqual(textured, titleBarOverlayColors('textured-gray', true, 'win32'))
  assert.deepEqual(titleBarOverlayColors('system', true, 'win32'), dark)
  assert.deepEqual(titleBarOverlayColors('system', false, 'win32'), light)
  assert.deepEqual(titleBarOverlayColors(undefined, true, 'win32'), dark)
  assert.deepEqual(titleBarOverlayColors('nope', false, 'win32'), light)
  for (const colors of [century, textured, light, dark]) {
    assert.match(colors.color, /^#[0-9a-f]{6}$/)
    assert.match(colors.symbolColor, /^#[0-9a-f]{6}$/)
    assert.notEqual(colors.color, colors.symbolColor)
  }
})

test('Linux textured themes expose the page grain and keep their own symbol colors', () => {
  for (const theme of ['century-blue', 'textured-gray']) {
    for (const dark of [false, true]) {
      const windows = titleBarOverlayColors(theme, dark, 'win32')
      const linux = titleBarOverlayColors(theme, dark, 'linux')
      assert.deepEqual(linux, { color: '#00000000', symbolColor: windows.symbolColor })
      assert.match(windows.color, /^#[0-9a-f]{6}$/, 'Linux must not mutate the Windows palette')
    }
  }
  for (const theme of ['light', 'dark', 'system', undefined, 'nope']) {
    for (const dark of [false, true]) {
      assert.deepEqual(titleBarOverlayColors(theme, dark, 'linux'), titleBarOverlayColors(theme, dark, 'win32'))
    }
  }
})

test('button colors stay tied to the CSS values they were measured from', () => {
  for (const name of ['century-blue', 'textured-gray']) {
    const block = themeBlock(name)
    const source = TITLE_BAR_COLOR_SOURCES[name]
    assert.match(block, new RegExp(`--emboss-surface:\\s*${cssValue(source.surface)};`))
    assert.match(block, new RegExp(`--emboss-ink:\\s*${cssValue(source.ink)};`))
    assert.match(block, new RegExp(`opacity='${source.grainOpacity}'`))
  }
  assert.match(shadcn, new RegExp(`--sidebar:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.light.surface)};`))
  assert.match(shadcn, new RegExp(`--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.light.ink)};`))
  assert.match(shadcn, new RegExp(`\\.dark \\{[\\s\\S]*--sidebar:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.dark.surface)};`))
  assert.match(shadcn, new RegExp(`\\.dark \\{[\\s\\S]*--sidebar-foreground:\\s*${cssValue(TITLE_BAR_COLOR_SOURCES.dark.ink)};`))
  assert.notEqual(titleBarOverlayColors('textured-gray', true, 'win32').color, '#2c2e34')
  assert.notEqual(titleBarOverlayColors('century-blue', false, 'win32').color, '#e7e8ee')
})

test('Linux window creation and live theme changes use the same platform-aware colors', () => {
  const index = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const variable = name => index.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(value => value.name.getText(index) === name))
  const factory = index.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createWindow')
  assert.ok(factory)
  const nativeTheme = new EventEmitter()
  nativeTheme.shouldUseDarkColors = true
  let prefs = { theme: 'textured-gray' }
  const listeners = new Set()
  class Window extends EventEmitter {
    static getFocusedWindow() { return null }
    constructor(options) { super(); this.options = options; this.colors = [] }
    isDestroyed() { return false }
    setTitleBarOverlay(colors) { this.colors.push(colors) }
    setMenuBarVisibility() {}
  }
  const dependencies = {
    process: { platform: 'linux' }, titleBarOverlayColors, nativeTheme,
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
  assert.deepEqual(win.options.titleBarOverlay, { ...titleBarOverlayColors(prefs.theme, true, 'linux'), height: 32 })
  for (const theme of ['century-blue', 'light', 'textured-gray', 'dark', 'system']) {
    prefs = { theme }
    for (const listener of listeners) listener(prefs, { theme })
    assert.deepEqual(win.colors.at(-1), titleBarOverlayColors(theme, true, 'linux'))
  }
  nativeTheme.shouldUseDarkColors = false
  nativeTheme.emit('updated')
  assert.deepEqual(win.colors.at(-1), titleBarOverlayColors('system', false, 'linux'))
  const count = win.colors.length
  for (const listener of listeners) listener(prefs, { locale: 'en-US' })
  assert.equal(win.colors.length, count)
  win.emit('closed')
  assert.equal(listeners.size, 0)
  assert.equal(nativeTheme.listenerCount('updated'), 0)
})
