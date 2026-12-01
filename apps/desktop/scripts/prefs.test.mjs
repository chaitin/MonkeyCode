/**
 * [INPUT]: 依赖真实偏好模块、临时目录与 Electron 替身。
 * [OUTPUT]: 验证偏好持久化、损坏文件保护、IPC 白名单、自定义色号校验与广播、本地背景边界、六档缩放和机器标识稳定性。
 * [POS]: 宿主设备身份与界面偏好的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const code = compile('../src/main/prefs.ts')
const ipcCode = compile('../src/main/ipc.ts')

test('shared workspace docking and dimensions persist with bounded values', t => {
  const f = fixture(t, {})
  for (const workspaceChatSide of ['left', 'right', 'top', 'bottom']) {
    f.set({ workspaceChatSide, workspaceChatWidth: 480, workspaceChatHeight: 360 })
    assert.equal(f.read().workspaceChatSide, workspaceChatSide)
    assert.equal(fixture(t, f.read()).get().workspaceChatHeight, 360)
  }
  const saved = f.read()
  for (const patch of [{ workspaceChatSide: 'middle' }, { workspaceChatWidth: 319 }, { workspaceChatWidth: 961 }, { workspaceChatHeight: 219 }, { workspaceChatHeight: 721 }]) {
    assert.throws(() => f.set({ theme: 'dark', ...patch }), /invalid_prefs/)
    assert.deepEqual(f.read(), saved, 'invalid dimensions reject the entire patch')
  }
})

test('custom accent colors persist across restarts and broadcast only safe hex values', t => {
  const f = fixture(t, { theme: 'dark' })
  for (const customAccent of ['#12AbEF', '#ffffff', '#000000']) {
    f.set({ accent: 'custom', customAccent })
    assert.equal(f.read().customAccent, customAccent)
    assert.equal(fixture(t, f.read()).get().customAccent, customAccent)
    assert.equal(f.broadcasts.at(-1)[1].customAccent, customAccent)
  }
  const saved = f.read()
  for (const customAccent of ['#abc', '#12345678', 'red', 'var(--primary)', '', null, 123]) {
    assert.throws(() => f.set({ accent: 'blue', customAccent }), /invalid_prefs/)
    assert.deepEqual(f.read(), saved, 'invalid color rejects the entire patch')
  }
  assert.deepEqual(f.nativeChanges, ['dark'], 'color changes never reset the native theme')
})

test('interface scale accepts exactly the six settings choices and rejects invalid patches atomically', t => {
  const f = fixture(t, { theme: 'dark' })
  for (const uiScale of [85, 90, 95, 100, 110, 120]) {
    f.set({ uiScale })
    assert.equal(f.read().uiScale, uiScale)
    assert.equal(fixture(t, f.read()).get().uiScale, uiScale)
  }
  for (const uiScale of [null, '90', 0, 84, 96, 125, NaN, Infinity]) {
    assert.throws(() => f.set({ theme: 'light', uiScale }), /invalid_prefs/)
    assert.deepEqual(f.read(), { theme: 'dark', uiScale: 120 })
  }
})

function fixture(t, saved, systemLanguages = ['zh-CN']) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-prefs-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'prefs.json')
  if (saved !== undefined) writeFileSync(path, JSON.stringify(saved))
  const handlers = new Map()
  const nativeChanges = []
  let themeSource = 'system'
  let systemDark = false
  const nativeTheme = {
    get themeSource() { return themeSource },
    set themeSource(value) { themeSource = value; nativeChanges.push(value) },
    get shouldUseDarkColors() { return themeSource === 'dark' || (themeSource === 'system' && systemDark) },
  }
  // IPC 只接受主窗口主 frame；handler 调用统一注入可信事件
  const broadcasts = []
  const webContents = { mainFrame: { url: 'app://monkeyai' }, isDestroyed: () => false, isCrashed: () => false, send: (...args) => broadcasts.push(args) }
  const window = { webContents, isDestroyed: () => false }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = { app: { getPath: () => dir, getPreferredSystemLanguages: () => systemLanguages, getLocale: () => 'fr-CA', isReady: () => true }, ipcMain: { handle: (name, fn) => handlers.set(name, (...args) => fn(event, ...args.slice(1))) }, BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) }, nativeTheme }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcCode)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : name === './locale' ? require('../src/main/locale.ts') : require(name), module.exports, module)
  module.exports.setupPrefs()
  return {
    api: module.exports, broadcasts, path,
    nativeTheme, nativeChanges,
    get: () => handlers.get('prefs:get')(),
    set: patch => handlers.get('prefs:set')({}, patch),
    read: () => JSON.parse(readFileSync(path, 'utf8')),
    system: dark => { systemDark = dark },
  }
}

test('saved appearance is applied before the window is created and restored on restart', t => {
  for (const theme of ['light', 'dark', 'system', 'century-blue', 'textured-gray']) {
    const f = fixture(t, { theme, locale: 'zh-CN' })
    assert.equal(f.nativeTheme.themeSource, theme === 'century-blue' ? 'light' : theme === 'textured-gray' ? 'dark' : theme)
    assert.deepEqual(f.get(), { theme, locale: 'zh-CN' })
    f.set({ theme: 'dark' })
    const restarted = fixture(t, f.read())
    assert.equal(restarted.nativeTheme.themeSource, 'dark')
  }
})

test('语言按首选顺序和文种匹配，只在手动选择时保存，旧偏好可重启恢复', t => {
  const f = fixture(t, {}, ['pt-BR', 'zh-Hant-HK', 'ar-EG'])
  assert.equal(f.get().locale, 'zh-TW')
  f.set({ sidebarOpen: false })
  assert.equal(f.broadcasts.at(-1)[1].locale, 'zh-TW')
  assert.equal(Object.hasOwn(f.read(), 'locale'), false)
  f.set({ locale: 'ja-JP' })
  assert.equal(f.broadcasts.at(-1)[1].locale, 'ja-JP')
  assert.equal(fixture(t, f.read(), ['ar-EG']).get().locale, 'ja-JP')
  assert.equal(fixture(t, { locale: 'en-US' }, ['es-MX']).get().locale, 'en-US')
  assert.equal(fixture(t, { locale: 'retired' }, ['es-MX']).get().locale, 'es-419')
  assert.equal(fixture(t, {}, ['ar-EG']).get().locale, 'ar')
  assert.equal(fixture(t, {}, []).get().locale, 'fr-FR')
  assert.equal(fixture(t, {}, ['zh-Hans-TW']).get().locale, 'zh-CN')
})

test('theme changes immediately update the native appearance and preserve other preferences', t => {
  const f = fixture(t, { locale: 'en-US', sidebarOpen: false, updates: { autoDownload: false } })
  for (const theme of ['dark', 'light', 'system', 'century-blue', 'textured-gray']) {
    const next = f.set({ theme })
    assert.equal(f.nativeTheme.themeSource, theme === 'century-blue' ? 'light' : theme === 'textured-gray' ? 'dark' : theme)
    assert.deepEqual(f.read(), next)
    assert.deepEqual(next, { theme, locale: 'en-US', sidebarOpen: false, updates: { autoDownload: false } })
  }
  f.set({ theme: 'system' })
  const changes = [...f.nativeChanges]
  f.set({ sidebarOpen: true })
  assert.deepEqual(f.nativeChanges, changes, 'unrelated or unchanged settings do not reset native appearance')
})

test('follow-system mode remains responsive to OS changes after an explicit theme', t => {
  const f = fixture(t, { theme: 'dark' })
  assert.equal(f.nativeTheme.shouldUseDarkColors, true)
  f.set({ theme: 'system' })
  assert.equal(f.nativeTheme.shouldUseDarkColors, false)
  f.system(true)
  assert.equal(f.nativeTheme.shouldUseDarkColors, true)
  assert.equal(f.read().theme, 'system')
})

test('missing or invalid theme values fall back to system appearance', t => {
  for (const saved of [undefined, null, {}, { theme: 'invalid' }, { theme: 1 }]) {
    const f = fixture(t, saved)
    assert.equal(f.nativeTheme.themeSource, 'system')
  }
  // 文件里的坏值只是回退；renderer 发来的坏值直接拒绝，不落盘
  const f = fixture(t, { theme: 'dark' })
  assert.throws(() => f.set({ theme: 'invalid' }), /invalid_prefs/)
  assert.equal(f.nativeTheme.themeSource, 'dark')
  assert.deepEqual(f.read(), { theme: 'dark' })
})

test('renderer preference patches accept only known keys with the right types', t => {
  const f = fixture(t, { theme: 'dark', locale: 'zh-CN', updates: { autoDownload: true } })
  // 侧栏手柄拖出的宽度只收 200–480 像素，与 apps/web 的范围一致
  for (const patch of [null, [], 'dark', { theme: 1 }, { locale: 42 }, { locale: 'zh CN' }, { sidebarOpen: 'yes' }, { sidebarWidth: 199 }, { sidebarWidth: 481 }, { sidebarWidth: '300' }, { sidebarWidth: Number.NaN }, { updates: { autoDownload: false } }, { theme: 'light', extra: true }, { workspaceChatSide: 'middle' }, { accent: 1 }, { accent: '' }, { accent: 'Blue' }, { accent: '#ff0000' }]) {
    assert.throws(() => f.set(patch), /invalid_prefs/)
  }
  assert.deepEqual(f.read(), { theme: 'dark', locale: 'zh-CN', updates: { autoDownload: true } }, 'rejected patches leave the file untouched')
  f.set({ theme: 'light', locale: 'en-US', sidebarOpen: false, sidebarWidth: 300, workspaceChatSide: 'right' })
  assert.deepEqual(f.read(), { theme: 'light', locale: 'en-US', sidebarOpen: false, sidebarWidth: 300, workspaceChatSide: 'right', updates: { autoDownload: true } }, 'main-only keys survive renderer patches')
  f.set({ renderUserMarkdown: false })
  assert.equal(f.read().renderUserMarkdown, false)
  assert.throws(() => f.set({ renderUserMarkdown: 'yes' }), /invalid_prefs/)
  assert.equal(f.read().renderUserMarkdown, false, 'a bad markdown switch does not replace the saved boolean')
})

test('accent color is stored as a plain identifier and does not touch the native appearance', t => {
  const f = fixture(t, { theme: 'dark' })
  const changes = [...f.nativeChanges]
  f.set({ accent: 'blue' })
  assert.deepEqual(f.read(), { theme: 'dark', accent: 'blue' })
  assert.deepEqual(f.nativeChanges, changes, 'switching accent keeps the native theme as it was')
  // 宿主不认识具体颜色：前端新增的标识照样能存，是否可用由前端判断
  f.set({ accent: 'newcolor' })
  assert.equal(fixture(t, f.read()).get().accent, 'newcolor')
})

test('preference listeners receive the merged preferences and the patch that changed them', t => {
  const f = fixture(t, { locale: 'zh-CN', theme: 'system' })
  const seen = []
  const stop = f.api.onPrefsChanged((next, patch) => seen.push({ next, patch }))
  f.set({ locale: 'en-US' })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].patch, { locale: 'en-US' })
  assert.deepEqual(seen[0].next, { locale: 'en-US', theme: 'system' })
  stop()
  f.set({ sidebarOpen: true })
  assert.equal(seen.length, 1, 'unsubscribed listeners are not called')
})

test('machine identity survives preference writes and restarts but cannot be changed by the renderer', t => {
  const f = fixture(t, { locale: 'zh-CN' })
  const id = f.api.machineId()
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  f.set({ locale: 'en-US' })
  assert.equal(f.api.machineId(), id)
  assert.equal(fixture(t, f.read()).api.machineId(), id)
  assert.throws(() => f.set({ machine_id: 'replacement' }), /invalid_prefs/)
  assert.equal(f.api.machineId(), id)
})

test('machine identity handles legacy preference files that are not objects', t => {
  for (const saved of [null, [], 42, 'old-value']) {
    const f = fixture(t, saved)
    const id = f.api.machineId()
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.equal(f.api.machineId(), id)
  }
})

test('损坏的偏好可按默认语言启动；自动记忆渲染模式、生成机器标识均保留原文件', t => {
  const f = fixture(t, { theme: 'dark' })
  const broken = '{"machine_id":"old","theme":'
  writeFileSync(f.path, broken)
  assert.equal(typeof f.get().locale, 'string')
  assert.throws(() => f.api.writePrefsPatch({ softwareRenderingVersion: '1' }), /invalid_prefs/)
  assert.throws(() => f.api.machineId(), /invalid_prefs/)
  assert.equal(readFileSync(f.path, 'utf8'), broken)
  assert.equal(f.broadcasts.length, 0)
})

test('local backgrounds persist, broadcast and reset without changing native appearance', t => {
  const background = { image: 'data:image/webp;base64,YWJj', opacity: 15, blur: 4, x: 50, y: 50 }
  const f = fixture(t, { theme: 'dark', accent: 'teal' })
  const changes = [...f.nativeChanges]
  f.set({ customBackground: background })
  assert.deepEqual(fixture(t, f.read()).get().customBackground, background)
  assert.deepEqual(f.broadcasts.at(-1), ['prefs:changed', { theme: 'dark', locale: 'zh-CN', accent: 'teal', customBackground: background }])
  const motion = { ...background, image: 'wallpaper:image:4b1c2d3e-5f60-4123-8abc-def012345678' }
  f.set({ customBackground: motion })
  assert.equal(f.read().customBackground.image, motion.image)
  f.set({ customBackground: background })
  for (const value of [{ ...background, opacity: 101 }, { ...background, blur: 21 }, { ...background, x: -1 }, { ...background, y: Infinity }, { ...background, image: 'https://example.invalid/a.jpg' }, { ...background, image: 'data:image/svg+xml;base64,YWJj' }, { ...background, image: 'data:image/png;base64,' + 'a'.repeat(1_400_000) }, { ...background, image: 'wallpaper:video:nope' }, { ...background, image: 'wallpaper:svg:4b1c2d3e-5f60-4123-8abc-def012345678' }, { ...background, extra: true }, {}, [], 'image']) {
    assert.throws(() => f.set({ theme: 'light', customBackground: value }), /invalid_prefs/)
    assert.deepEqual(f.read().customBackground, background)
    assert.equal(f.read().theme, 'dark')
  }
  f.set({ customBackground: null })
  assert.deepEqual(f.read(), { theme: 'dark', accent: 'teal', customBackground: null })
  assert.deepEqual(f.nativeChanges, changes)
})
