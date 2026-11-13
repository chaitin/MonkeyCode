import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
dom.window.PointerEvent ??= dom.window.MouseEvent
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'KeyboardEvent', 'PointerEvent', 'MutationObserver', 'NodeFilter', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  const value = dom.window[name]
  Object.defineProperty(globalThis, name, { configurable: true, value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(dom.window) : value })
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('react-dom/client')
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

/** 按键模型是纯函数，直接编译源码加载，不经打包器 */
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))
const bridgeCode = ts.transpileModule(readFileSync(bridgePath, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const bridgeModule = { exports: {} as any }
new Function('require', 'exports', 'module', bridgeCode)(require, bridgeModule.exports, bridgeModule)
const { strokeCombo, normalizeCombo, comboKeys, comboMatches } = bridgeModule.exports

// -- 图标仅作装饰；行为测试不加载图标包的 CommonJS 入口。 --
const iconMocks = {
  '@hugeicons/core-free-icons': { RotateLeft01Icon: [] },
  '@hugeicons/react': { HugeiconsIcon: () => null },
}

test('shortcuts are matched by physical key, so Caps Lock and non-latin layouts keep working', () => {
  const press = (extra: Record<string, unknown>) => ({ key: 'b', code: 'KeyB', meta: false, control: false, alt: false, shift: false, ...extra })
  assert.equal(strokeCombo(press({ meta: true }), true), 'mod+b')
  // Caps Lock 开着时 key 是 'B'，俄语布局下 key 是 'и'：只看 code 就都还是同一个键
  assert.equal(strokeCombo(press({ key: 'B', meta: true }), true), 'mod+b')
  assert.equal(strokeCombo(press({ key: 'и', meta: true }), true), 'mod+b')
  assert.equal(strokeCombo(press({ meta: true, shift: true }), true), 'mod+shift+b')
  // 平台决定哪个是 mod；另一个修饰键按着就不是我们的组合（macOS 的 Ctrl+B 留给终端）
  assert.equal(strokeCombo(press({ control: true }), false), 'mod+b')
  assert.equal(strokeCombo(press({ control: true }), true), null)
  assert.equal(strokeCombo(press({ meta: true, control: true }), true), null)
  // 只按下修饰键时还没有组合可言
  assert.equal(strokeCombo({ key: 'Meta', code: 'MetaLeft', meta: true }, true), null)
  // 输入法组合中的按键没有可用的 code / key
  assert.equal(strokeCombo({ key: 'Process', code: '' }, true), null)
})

test('combinations are normalized, validated and rendered per platform', () => {
  assert.equal(normalizeCombo('Shift+MOD+B'), 'mod+shift+b')
  assert.equal(normalizeCombo('mod+,'), 'mod+,')
  for (const bad of ['', 'mod', 'mod+', 'super+b', 'mod+shift+shift+b', 'mod+f13']) assert.equal(normalizeCombo(bad), null, bad)
  assert.deepEqual(comboKeys('mod+shift+b', true), ['⌘', '⇧', 'B'])
  assert.deepEqual(comboKeys('mod+shift+b', false), ['Ctrl', 'Shift', 'B'])
  assert.deepEqual(comboKeys('escape', true), ['Esc'])
  assert.equal(comboMatches({ key: 'b', code: 'KeyB', meta: true }, 'MOD+B', true), true)
})

const loader = () => {
  const host = { platform: 'darwin', onHotkey: (listener: (combo: string) => void) => { hostListeners.add(listener); return () => hostListeners.delete(listener) } }
  const prefs = { shortcuts: {} as Record<string, string> }
  const { load, source } = createSourceLoader({
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@monkeyai/host-bridge': bridgeModule.exports,
    '@/services/host': { host },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select(prefs) },
  })
  return { module: load(source('shared/hotkeys/useHotkey.ts')), prefs }
}
const hostListeners = new Set<(combo: string) => void>()

async function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await React.act(async () => root.render(element))
  return {
    container,
    unmount: async () => {
      await React.act(async () => root.unmount())
      container.remove()
    },
  }
}

const keydown = (init: KeyboardEventInit) => new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

test('one registration covers the page, the native views and the user’s own binding', async (t) => {
  const { module } = loader()
  const fired: string[] = []
  const Probe = () => {
    module.useHotkey('toggleSidebar', () => fired.push('sidebar'))
    module.useHotkey('toggleWorkspace', () => fired.push('workspace'), false)
    return null
  }
  const view = await mount(React.createElement(Probe))
  t.after(view.unmount)

  await React.act(async () => void window.dispatchEvent(keydown({ key: 'b', code: 'KeyB', metaKey: true })))
  assert.deepEqual(fired, ['sidebar'])

  // 原生视图（内嵌浏览器、HTML 预览）里的按键由宿主转发回来
  await React.act(async () => { for (const listener of hostListeners) listener('mod+b') })
  assert.deepEqual(fired, ['sidebar', 'sidebar'])

  // enabled 为 false 的动作不占用按键
  await React.act(async () => void window.dispatchEvent(keydown({ key: 'b', code: 'KeyB', metaKey: true, shiftKey: true })))
  assert.deepEqual(fired, ['sidebar', 'sidebar'])

  // 弹窗或菜单打开时，背后工作台的快捷键让位
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  document.body.append(dialog)
  await React.act(async () => void window.dispatchEvent(keydown({ key: 'b', code: 'KeyB', metaKey: true })))
  await React.act(async () => { for (const listener of hostListeners) listener('mod+b') })
  assert.deepEqual(fired, ['sidebar', 'sidebar'])
  dialog.remove()

  // 已经被终端这类组件消费掉的按键不再触发
  const consumed = keydown({ key: 'b', code: 'KeyB', metaKey: true })
  consumed.preventDefault()
  await React.act(async () => void window.dispatchEvent(consumed))
  assert.deepEqual(fired, ['sidebar', 'sidebar'])
})

test('a rebound shortcut takes effect without reload and the default key stops firing', async (t) => {
  const { module, prefs } = loader()
  const fired: string[] = []
  const Probe = () => {
    module.useHotkey('toggleSidebar', () => fired.push('sidebar'))
    return null
  }
  prefs.shortcuts = { toggleSidebar: 'mod+alt+k', unknownAction: 'mod+j', toggleWorkspace: 'nonsense' }
  const view = await mount(React.createElement(Probe))
  t.after(view.unmount)

  await React.act(async () => void window.dispatchEvent(keydown({ key: 'k', code: 'KeyK', metaKey: true, altKey: true })))
  assert.deepEqual(fired, ['sidebar'])
  // 改过之后默认键不再生效
  await React.act(async () => void window.dispatchEvent(keydown({ key: 'b', code: 'KeyB', metaKey: true })))
  assert.deepEqual(fired, ['sidebar'])
})

test('rebinding rejects combinations that would swallow typing or collide with another action', () => {
  const { load, source } = createSourceLoader({ '@monkeyai/host-bridge': bridgeModule.exports })
  const registry = load(source('shared/hotkeys/registry.ts'))
  const bindings = registry.resolveHotkeys({ toggleSidebar: 'MOD+Alt+K', unknownAction: 'mod+j', settings: 'nonsense' })
  assert.equal(bindings.toggleSidebar, 'mod+alt+k')
  assert.equal(bindings.settings, registry.DEFAULT_HOTKEYS.settings)
  assert.equal('unknownAction' in bindings, false)

  assert.equal(registry.checkBinding('newSession', 'mod+p', bindings), null)
  assert.equal(registry.checkBinding('newSession', 'p', bindings), 'needsModifier')
  assert.equal(registry.checkBinding('newSession', 'shift+p', bindings), 'needsModifier')
  assert.equal(registry.checkBinding('newSession', 'mod+alt+k', bindings), 'conflict')
  assert.equal(registry.checkBinding('toggleSidebar', 'mod+alt+k', bindings), null)
  assert.equal(registry.checkBinding('newSession', 'mod+f13', bindings), 'invalid')
})

test('the settings page records a new key, refuses a taken one, and restores the default', async (t) => {
  const saved: Record<string, unknown>[] = []
  const prefs = { shortcuts: {} as Record<string, string>, update: (patch: Record<string, unknown>) => { saved.push(patch); Object.assign(prefs, patch) } }
  const { load, source } = createSourceLoader({
    ...iconMocks,
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@monkeyai/host-bridge': bridgeModule.exports,
    '@/services/host': { host: { platform: 'darwin', onHotkey: () => () => {} } },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select(prefs) },
    '@/features/workspace/terminal-clipboard': { terminalShortcutLabel: () => '⌘C' },
  })
  const { ShortcutsSection } = load(source('pages/settings/sections/ShortcutsSection.tsx'))
  const view = await mount(React.createElement(ShortcutsSection))
  t.after(view.unmount)

  const rowOf = (action: string) => [...view.container.querySelectorAll('li')].find((row) => row.textContent?.includes(action))!
  const record = async (action: string, init: KeyboardEventInit) => {
    const edit = [...rowOf(action).querySelectorAll('button')].find((button) => button.title === 'settings.shortcuts.edit')!
    await React.act(async () => edit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    await React.act(async () => void window.dispatchEvent(keydown(init)))
  }

  // 撞上别的动作时不保存，界面给出原因
  await record('toggleSidebar', { key: 'n', code: 'KeyN', metaKey: true })
  assert.deepEqual(saved, [])
  assert.match(view.container.textContent ?? '', /settings\.shortcuts\.errors\.conflict/)
  // 没有修饰键的组合会吃掉正常输入，同样拒绝
  await React.act(async () => void window.dispatchEvent(keydown({ key: 'k', code: 'KeyK' })))
  assert.deepEqual(saved, [])
  assert.match(view.container.textContent ?? '', /settings\.shortcuts\.errors\.needsModifier/)

  await React.act(async () => void window.dispatchEvent(keydown({ key: 'k', code: 'KeyK', metaKey: true, shiftKey: true })))
  assert.deepEqual(saved, [{ shortcuts: { toggleSidebar: 'mod+shift+k' } }])
  assert.match(rowOf('toggleSidebar').textContent ?? '', /⌘⇧K/)

  const reset = [...rowOf('toggleSidebar').querySelectorAll('button')].find((button) => button.title === 'settings.shortcuts.reset')!
  await React.act(async () => reset.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
  assert.deepEqual(saved.at(-1), { shortcuts: {} })
})

test('a new default that lands on a key the user already took stays unbound instead of sharing it', async (t) => {
  const { load, source } = createSourceLoader({ '@monkeyai/host-bridge': bridgeModule.exports })
  const registry = load(source('shared/hotkeys/registry.ts'))
  const bindings = registry.resolveHotkeys({ toggleWorkspace: 'mod+k' })
  assert.equal(bindings.toggleWorkspace, 'mod+k')
  assert.equal(bindings.searchSessions, '', 'the user’s own choice wins over a default added later')
  // 搜索把 ⌘K 留给网页，宿主不替内嵌页面截它；空着的动作也不向宿主要键
  assert.deepEqual(registry.forwardedCombos(registry.DEFAULT_HOTKEYS), ['mod+n', 'mod+,', 'mod+b', 'mod+shift+b'])
  assert.deepEqual(registry.forwardedCombos(bindings), ['mod+n', 'mod+,', 'mod+b', 'mod+k'])

  const { module, prefs } = loader()
  prefs.shortcuts = { toggleWorkspace: 'mod+k' }
  const fired: string[] = []
  const Probe = () => {
    module.useHotkey('searchSessions', () => fired.push('search'))
    module.useHotkey('toggleWorkspace', () => fired.push('workspace'))
    return null
  }
  const view = await mount(React.createElement(Probe))
  t.after(view.unmount)
  await React.act(async () => void window.dispatchEvent(keydown({ key: 'k', code: 'KeyK', metaKey: true })))
  await React.act(async () => { for (const listener of hostListeners) listener('mod+k') })
  assert.deepEqual(fired, ['workspace', 'workspace'], 'one key, one action')
})

test('the settings page shows an unbound action as not set, with nothing of its own to reset', async (t) => {
  const prefs = { shortcuts: { toggleWorkspace: 'mod+k' } as Record<string, string>, update() {} }
  const { load, source } = createSourceLoader({
    ...iconMocks,
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@monkeyai/host-bridge': bridgeModule.exports,
    '@/services/host': { host: { platform: 'darwin', onHotkey: () => () => {} } },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select(prefs) },
    '@/features/workspace/terminal-clipboard': { terminalShortcutLabel: () => '⌘C' },
  })
  const { ShortcutsSection } = load(source('pages/settings/sections/ShortcutsSection.tsx'))
  const view = await mount(React.createElement(ShortcutsSection))
  t.after(view.unmount)
  const rowOf = (action: string) => [...view.container.querySelectorAll('li')].find((row) => row.textContent?.includes(`actions.${action}`))!
  const resetOf = (action: string) => [...rowOf(action).querySelectorAll('button')].find((button) => button.title === 'settings.shortcuts.reset')!
  assert.match(rowOf('searchSessions').textContent ?? '', /settings\.shortcuts\.unset/)
  assert.equal(resetOf('searchSessions').disabled, true, 'resetting this row could not get ⌘K back')
  assert.match(rowOf('toggleWorkspace').textContent ?? '', /⌘K/)
  assert.equal(resetOf('toggleWorkspace').disabled, false)
})

test('⌘K opens the search dialog without touching the sidebar, only when there is something to search', async (t) => {
  const { create } = require('zustand')
  const sessions = create(() => ({ sessions: [] as unknown[] }))
  const projects = create(() => ({ projects: [] as unknown[] }))
  const sent: string[][] = []
  const { load, source } = createSourceLoader({
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@monkeyai/host-bridge': bridgeModule.exports,
    'react-router': { useNavigate: () => () => {}, useLocation: () => ({ pathname: '/sessions/live', search: '', state: null }) },
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ toggleSidebar() {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ toggle() {}, available: false }) },
    '@/services/host': { host: { platform: 'darwin', setHotkeys: async (list: string[]) => { sent.push(list) }, onHotkey: () => () => {} } },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ shortcuts: {} }) },
    '@/features/sessions/store': { useSessions: sessions },
    '@/features/projects/store': { useProjects: projects },
  })
  const { GlobalHotkeys } = load(source('app/shell/GlobalHotkeys.tsx'))
  const { useSearchDialog } = load(source('app/shell/search-dialog.ts'))
  const view = await mount(React.createElement(GlobalHotkeys))
  t.after(view.unmount)
  const pressK = async () => {
    const event = keydown({ key: 'k', code: 'KeyK', metaKey: true })
    await React.act(async () => void window.dispatchEvent(event))
    return event
  }

  assert.deepEqual(sent.at(-1), ['mod+n', 'mod+,', 'mod+b', 'mod+shift+b'], 'web pages in the embedded views keep their own ⌘K')
  // 没东西可搜：按键放过去
  assert.equal((await pressK()).defaultPrevented, false)
  assert.equal(useSearchDialog.getState().open, false)
  await React.act(async () => projects.setState({ projects: [{ id: 'p' }] }))
  assert.equal((await pressK()).defaultPrevented, true)
  assert.equal(useSearchDialog.getState().open, true)
})

test('⌘N opens a new session inside the project of the conversation it leaves', async (t) => {
  const { create } = require('zustand')
  const sessions = create(() => ({
    ready: true,
    views: {} as Record<string, { projectId?: string }>,
    sessions: [{ id: 'scripted', projectId: 'p-scripted' }, { id: 'loose' }] as { id: string; projectId?: string }[],
  }))
  let pathname = '/sessions/scripted'
  const navigations: unknown[][] = []
  const { load, source } = createSourceLoader({
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@monkeyai/host-bridge': bridgeModule.exports,
    'react-router': {
      useNavigate: () => (path: string, options: unknown) => { navigations.push([path, options]) },
      useLocation: () => ({ pathname, search: '', state: null }),
    },
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ toggleSidebar() {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ toggle() {}, available: false }) },
    '@/services/host': { host: { platform: 'darwin', setHotkeys: async () => {}, onHotkey: () => () => {} } },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ shortcuts: {} }) },
    '@/features/sessions/store': { useSessions: sessions },
    '@/features/projects/store': { useProjects: create(() => ({ projects: [] as unknown[] })) },
  })
  const { GlobalHotkeys } = load(source('app/shell/GlobalHotkeys.tsx'))
  const last = () => navigations.at(-1) as [string, { flushSync?: boolean; state?: { focusComposer?: string } }]
  // 路径换页会重新挂载工作台，快捷键回调随之重算。
  const pressN = async (at: string) => {
    pathname = at
    const view = await mount(React.createElement(GlobalHotkeys))
    await React.act(async () => void window.dispatchEvent(keydown({ key: 'n', code: 'KeyN', metaKey: true })))
    await view.unmount()
  }

  await pressN('/sessions/scripted')
  assert.equal(last()[0], '/projects/p-scripted', 'the live view is consulted first')
  assert.equal(last()[1].flushSync, true)
  assert.ok(last()[1].state?.focusComposer, 'the new page focuses its composer')

  // 视图已被淘汰时回退到列表摘要。
  sessions.setState({ views: { scripted: { projectId: undefined } } })
  await pressN('/sessions/scripted')
  assert.equal(last()[0], '/projects/p-scripted')

  await pressN('/sessions/loose')
  assert.equal(last()[0], '/')

  await pressN('/sessions/creating/token')
  assert.equal(last()[0], '/', 'a creation page has no previous conversation to inherit')
})

test('the fixed terminal shortcuts list Cmd+K clear only on macOS, where the terminal takes it over', async () => {
  for (const [platform, listed] of [['darwin', true], ['win32', false], ['linux', false]] as const) {
    const { load, source } = createSourceLoader({
      ...iconMocks,
      react: React,
      'react/jsx-runtime': require('react/jsx-runtime'),
      'react-i18next': fakeTranslation(),
      '@monkeyai/host-bridge': bridgeModule.exports,
      '@/services/host': { host: { platform, onHotkey: () => () => {} } },
      '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ shortcuts: {}, update() {} }) },
    })
    const { ShortcutsSection } = load(source('pages/settings/sections/ShortcutsSection.tsx'))
    const view = await mount(React.createElement(ShortcutsSection))
    const clear = [...view.container.querySelectorAll('li')].find((row) => row.textContent?.includes('settings.shortcuts.terminal.clear'))
    assert.equal(clear?.textContent, listed ? 'settings.shortcuts.terminal.clear⌘K' : undefined, platform)
    await view.unmount()
  }
})
