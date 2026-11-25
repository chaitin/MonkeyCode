/**
 * [INPUT]: 依赖偏好仓库与宿主替身。
 * [OUTPUT]: 验证界面偏好恢复、自定义色号校验与同步，以及背景默认值、删除恢复与保存失败。
 * [POS]: 本机界面偏好的状态回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DEFAULT_BACKGROUND_OPTIONS } from '../../../packages/host-bridge/src/theme-background.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/shared/prefs/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(saved: Record<string, unknown> | Promise<Record<string, unknown>>, failWrites = false, forceColorTheme?: 'light' | 'dark') {
  const writes: unknown[] = []
  const listeners: ((prefs: Record<string, unknown>) => void)[] = []
  const host = { getPrefs: async () => saved, setPrefs: async (patch: unknown) => { if (failWrites) throw new Error('disk_full'); writes.push(patch) }, onPrefsChanged: (listener: (prefs: Record<string, unknown>) => void) => { listeners.push(listener); return () => {} } }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', '__MONKEYAI_OEM__', code)((name: string) => name === '@/services/host' ? { host } : require(name), module.exports, module, { forceColorTheme })
  return { store: module.exports.usePrefs, writes, listeners }
}

test('固定主题覆盖历史值与跨窗口广播，且不会把锁定值写回设备', async () => {
  for (const mode of ['light', 'dark'] as const) {
    const { store, writes, listeners } = fixture({ theme: 'textured-gray' }, false, mode)
    await store.getState().hydrate()
    listeners[0]!({ theme: 'system' })
    store.getState().update({ theme: 'century-blue' })
    assert.equal(store.getState().theme, mode)
    assert.deepEqual(writes, [])
    store.getState().update({ theme: 'system', wideChat: true })
    assert.deepEqual(writes, [{ wideChat: true }])
  }
})

test('saved themes agree with native appearance and invalid values default to following the system', async () => {
  for (const value of ['system', 'light', 'dark', 'century-blue', 'textured-gray', 'invalid', '', null, 1, undefined]) {
    const { store } = fixture({ theme: value, locale: 'en-US', sidebarOpen: false })
    await store.getState().hydrate()
    const state = store.getState()
    assert.equal(state.theme, value === 'light' || value === 'dark' || value === 'century-blue' || value === 'textured-gray' ? value : 'system')
    assert.equal(state.locale, 'en-US')
    assert.equal(state.sidebarOpen, false)
    assert.equal(state.hydrated, true)
  }
})

test('其他窗口在启动期间切换语言时，迟到的旧偏好不会覆盖广播', async () => {
  let finish!: (state: Record<string, unknown>) => void
  const f = fixture(new Promise(resolve => { finish = resolve }))
  const reading = f.store.getState().hydrate()
  f.listeners[0]!({ locale: 'ja-JP' })
  f.listeners[0]!({ locale: 'ar' })
  finish({ locale: 'zh-CN' })
  await reading
  assert.equal(f.store.getState().locale, 'ar')
  assert.equal(f.store.getState().hydrated, true)
  assert.deepEqual(f.writes, [])
})

test('design chat side accepts four edges and height stays in range', async () => {
  for (const [value, expected] of [['left', 'left'], ['right', 'right'], ['top', 'top'], ['bottom', 'bottom'], ['middle', 'right']] as const) {
    const { store } = fixture({ designChatSide: value })
    await store.getState().hydrate()
    assert.equal(store.getState().designChatSide, expected)
  }
  for (const [value, expected] of [[360, 360], [359.6, 360], [219, undefined], [721, undefined], ['360', undefined]] as const) {
    const { store } = fixture({ designChatHeight: value })
    await store.getState().hydrate()
    assert.equal(store.getState().designChatHeight, expected)
  }
})

test('workspace chat side accepts four edges for every expert', async () => {
  for (const [value, expected] of [['left', 'left'], ['right', 'right'], ['top', 'top'], ['bottom', 'bottom'], [1, 'left']] as const) {
    const { store } = fixture({ workspaceChatSide: value })
    await store.getState().hydrate()
    assert.equal(store.getState().workspaceChatSide, expected)
  }
  for (const [key, values] of [['workspaceChatWidth', [320, 480, 960]], ['workspaceChatHeight', [220, 360, 720]]] as const) {
    for (const value of [...values, -1, 2000, NaN, '480']) {
      const { store } = fixture({ [key]: value })
      await store.getState().hydrate()
      assert.equal(store.getState()[key], values.includes(value as never) ? value : undefined)
    }
  }
})

test('interface scale defaults to 100%, restores only supported choices and synchronizes between workbenches', async () => {
  for (const value of [85, 90, 95, 100, 110, 120, undefined, null, '90', 0, 96, 125, NaN, Infinity]) {
    const f = fixture({ uiScale: value })
    await f.store.getState().hydrate()
    assert.equal(f.store.getState().uiScale, [85, 90, 95, 100, 110, 120].includes(value as number) ? value : 100)
  }
  const f = fixture({})
  await f.store.getState().hydrate()
  f.store.getState().update({ uiScale: 90 })
  assert.deepEqual(f.writes, [{ uiScale: 90 }])
  f.listeners[0]({ uiScale: 85 })
  assert.equal(f.store.getState().uiScale, 85)
  assert.deepEqual(f.writes, [{ uiScale: 90 }], 'broadcasts do not write back')
})

test('saved design chat widths are restored only within supported bounds', async () => {
  for (const [value, expected] of [[520, 520], [519.6, 520], [319, undefined], [961, undefined], [Infinity, undefined], ['520', undefined]] as const) {
    const { store } = fixture({ designChatWidth: value })
    await store.getState().hydrate()
    assert.equal(store.getState().designChatWidth, expected)
  }
})

test('saved sidebar widths are restored only within the draggable range and drags are forwarded to the host', async () => {
  // 范围与侧栏手柄的 minWidth / maxWidth 一致：越界的值当没拖过，回到组件默认宽度
  for (const [value, expected] of [[320, 320], [319.6, 320], [200, 200], [480, 480], [199, undefined], [481, undefined], [Number.NaN, undefined], ['320', undefined]] as const) {
    const { store } = fixture({ sidebarWidth: value })
    await store.getState().hydrate()
    assert.equal(store.getState().sidebarWidth, expected)
  }
  const { store, writes } = fixture({})
  store.getState().update({ sidebarWidth: 333 })
  assert.equal(store.getState().sidebarWidth, 333)
  assert.deepEqual(writes.at(-1), { sidebarWidth: 333 })
})

test('user markdown display defaults on and only restores a boolean', async () => {
  const fresh = fixture({})
  await fresh.store.getState().hydrate()
  assert.equal(fresh.store.getState().renderUserMarkdown, true)
  for (const [value, expected] of [[false, false], [true, true], ['true', true], [0, true]] as const) {
    const { store } = fixture({ renderUserMarkdown: value })
    await store.getState().hydrate()
    assert.equal(store.getState().renderUserMarkdown, expected)
  }
  const { store, writes } = fixture({})
  store.getState().update({ renderUserMarkdown: false })
  assert.equal(store.getState().renderUserMarkdown, false)
  assert.deepEqual(writes.at(-1), { renderUserMarkdown: false })
})

test('theme selection updates the page and forwards the same mode to the native host', () => {
  const { store, writes } = fixture({})
  for (const theme of ['dark', 'light', 'system']) {
    store.getState().update({ theme })
    assert.equal(store.getState().theme, theme)
    assert.deepEqual(writes.at(-1), { theme })
  }
})

test('saved accent colors are restored only while the settings still offer them', async () => {
  // 下线的颜色（amber）、大小写不对或类型不对的值都退回默认墨色，根元素不会挂上没有色值的标识
  for (const [value, expected] of [['blue', 'blue'], ['ink', 'ink'], ['pink', 'pink'], ['amber', 'ink'], ['Blue', 'ink'], ['', 'ink'], [1, 'ink'], [null, 'ink'], [undefined, 'ink']] as const) {
    const { store } = fixture({ accent: value, theme: 'dark' })
    await store.getState().hydrate()
    assert.equal(store.getState().accent, expected)
    assert.equal(store.getState().theme, 'dark', 'accent and light or dark mode are independent')
  }
})

test('accent selection updates the store and persists only the accent', () => {
  const { store, writes } = fixture({})
  store.getState().update({ accent: 'teal' })
  assert.equal(store.getState().accent, 'teal')
  assert.deepEqual(writes.at(-1), { accent: 'teal' })
})

test('custom accent restores, persists and broadcasts while rejecting unsafe color values', async () => {
  for (const customAccent of ['#12AbEF', '#ffffff', '#000000', '#abc', 'red', '#12345678', 'var(--primary)', '', null, 123]) {
    const f = fixture({ accent: 'custom', customAccent })
    await f.store.getState().hydrate()
    assert.equal(f.store.getState().accent, 'custom')
    assert.equal(f.store.getState().customAccent, typeof customAccent === 'string' && /^#[0-9a-f]{6}$/i.test(customAccent) ? customAccent : '#7C3AED')
  }
  const f = fixture({ accent: 'custom', customAccent: '#123456' })
  await f.store.getState().hydrate()
  f.store.getState().update({ accent: 'custom', customAccent: '#ABCDEF' })
  assert.deepEqual(f.writes, [{ accent: 'custom', customAccent: '#ABCDEF' }])
  f.listeners[0]({ accent: 'custom', customAccent: '#654321' })
  assert.equal(f.store.getState().customAccent, '#654321')
  f.listeners[0]({ customAccent: 'url(https://invalid)' })
  assert.equal(f.store.getState().customAccent, '#654321')
  assert.equal(f.writes.length, 1, 'broadcasts do not write back')
})

test('host broadcasts update a background workbench without writing preferences back in a loop', async () => {
  const f = fixture({ theme: 'light' })
  await f.store.getState().hydrate()
  await f.store.getState().hydrate()
  assert.equal(f.listeners.length, 1)
  f.listeners[0]({ theme: 'dark', locale: 'en-US', shortcuts: { newSession: 'mod+n' } })
  assert.equal(f.store.getState().theme, 'dark')
  assert.equal(f.store.getState().locale, 'en-US')
  assert.deepEqual(f.store.getState().shortcuts, { newSession: 'mod+n' })
  assert.deepEqual(f.writes, [])
})

const background = { image: 'data:image/webp;base64,YWJj', opacity: 15, blur: 4, x: 50, y: 50 }

test('new uploads default to centered positioning and approved effects without a bundled picture', () => {
  assert.deepEqual(DEFAULT_BACKGROUND_OPTIONS, { opacity: 25, blur: 3, x: 50, y: 50 })
  assert.equal('image' in DEFAULT_BACKGROUND_OPTIONS, false)
})

test('fresh installations never seed a built-in background image', async () => {
  const f = fixture({})
  assert.equal(f.store.getState().customBackground, null)
  await f.store.getState().hydrate()
  assert.equal(f.store.getState().customBackground, null)
  assert.deepEqual(f.writes, [])
})

test('local background restores only bounded inline rasters, independent of theme and accent', async () => {
  const valid = fixture({ customBackground: background, theme: 'dark', accent: 'teal' })
  await valid.store.getState().hydrate()
  assert.deepEqual(valid.store.getState().customBackground, background)
  const motion = { ...background, image: 'wallpaper:video:4b1c2d3e-5f60-4123-8abc-def012345678' }
  const motionFixture = fixture({ customBackground: motion })
  await motionFixture.store.getState().hydrate()
  assert.deepEqual(motionFixture.store.getState().customBackground, motion)
  for (const value of [undefined, {}, [], { ...background, image: 'https://example.invalid/private.png' }, { ...background, image: 'data:image/svg+xml;base64,YWJj' }, { ...background, image: 'data:image/png;base64,YWJj"' }, { ...background, image: 'data:image/webp;base64,' + 'a'.repeat(1_400_000) }, { ...background, image: 'wallpaper:image:not-a-uuid' }, { ...background, image: 'wallpaper:svg:4b1c2d3e-5f60-4123-8abc-def012345678' }, ...['opacity', 'blur', 'x', 'y'].flatMap(key => [NaN, Infinity, -1, '15', 101].map(value => ({ ...background, [key]: value })))]) {
    const f = fixture({ customBackground: value })
    await f.store.getState().hydrate()
    assert.equal(f.store.getState().customBackground, null)
  }
  assert.equal(valid.store.getState().theme, 'dark')
  assert.equal(valid.store.getState().accent, 'teal')
})

test('background previews never write; successful saves, broadcasts and removal preserve the theme', async () => {
  const f = fixture({ theme: 'textured-gray' })
  await f.store.getState().hydrate()
  f.store.getState().previewBackground(background)
  assert.equal(f.store.getState().customBackground, null)
  assert.deepEqual(f.writes, [])
  await f.store.getState().saveBackground(background)
  assert.deepEqual(f.writes, [{ customBackground: background }])
  assert.equal(f.store.getState().backgroundPreview, undefined)
  f.listeners[0]({ customBackground: { ...background, opacity: 25 } })
  assert.equal(f.store.getState().customBackground.opacity, 25)
  await f.store.getState().saveBackground(null)
  assert.equal(f.store.getState().customBackground, null)
  assert.deepEqual(f.writes.at(-1), { customBackground: null })
  assert.equal(f.store.getState().backgroundPreview, undefined)
  assert.equal(f.store.getState().theme, 'textured-gray')
  const restarted = fixture(Object.assign({ theme: 'textured-gray' }, ...f.writes))
  await restarted.store.getState().hydrate()
  assert.equal(restarted.store.getState().customBackground, null)
  assert.equal(restarted.store.getState().theme, 'textured-gray')
})

test('a failed background save keeps the last persisted background and rejects invalid saves', async () => {
  const f = fixture({ customBackground: background }, true)
  await f.store.getState().hydrate()
  await assert.rejects(f.store.getState().saveBackground(null), /disk_full/)
  assert.deepEqual(f.store.getState().customBackground, background)
  await assert.rejects(f.store.getState().saveBackground({ ...background, opacity: 101 }), /invalid_background/)
  assert.deepEqual(f.writes, [])
})
