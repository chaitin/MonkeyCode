/**
 * [INPUT]: 依赖偏好仓库与宿主替身。
 * [OUTPUT]: 验证偏好恢复、校验与保存。
 * [POS]: 本机界面偏好的状态回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/shared/prefs/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(saved: Record<string, unknown>) {
  const writes: unknown[] = []
  const listeners: ((prefs: Record<string, unknown>) => void)[] = []
  const host = { getPrefs: async () => saved, setPrefs: async (patch: unknown) => { writes.push(patch) }, onPrefsChanged: (listener: (prefs: Record<string, unknown>) => void) => { listeners.push(listener); return () => {} } }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)((name: string) => name === '@/services/host' ? { host } : require(name), module.exports, module)
  return { store: module.exports.usePrefs, writes, listeners }
}

test('saved themes agree with native appearance and invalid values default to following the system', async () => {
  for (const value of ['system', 'light', 'dark', 'invalid', '', null, 1, undefined]) {
    const { store } = fixture({ theme: value, locale: 'en-US', sidebarOpen: false })
    await store.getState().hydrate()
    const state = store.getState()
    assert.equal(state.theme, value === 'light' || value === 'dark' ? value : 'system')
    assert.equal(state.locale, 'en-US')
    assert.equal(state.sidebarOpen, false)
    assert.equal(state.hydrated, true)
  }
})

test('workspace chat side only accepts left or right', async () => {
  for (const [value, expected] of [['left', 'left'], ['right', 'right'], ['top', 'left'], [1, 'left']] as const) {
    const { store } = fixture({ workspaceChatSide: value })
    await store.getState().hydrate()
    assert.equal(store.getState().workspaceChatSide, expected)
  }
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
