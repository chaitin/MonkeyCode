/**
 * [INPUT]: 依赖主题揭开实现、揭开样式、外观设置分区与隔离 DOM。
 * [OUTPUT]: 验证圆形从点击处或按钮中心铺开，异常时立即切换，设置按钮在截取新画面前写好主题。
 * [POS]: 主题切换动效的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { revealTheme, themeRevealOrigin } from '../src/shared/theme/theme-transition.ts'

const css = readFileSync(new URL('../src/shared/theme/theme-transition.css', import.meta.url), 'utf8')

test('the circle reveal covers the page from the chosen point and does not wash out', () => {
  assert.match(css, /circle\(0% at var\(--theme-vt-origin, 50% 50%\)\)/)
  assert.match(css, /circle\(150% at var\(--theme-vt-origin, 50% 50%\)\)/)
  assert.match(css, /700ms cubic-bezier\(0\.4, 0, 0\.2, 1\) both/)
  assert.match(css, /html\[data-theme-vt='circle'\]::view-transition-old\(root\) \{[^}]*animation:\s*none/s)
  assert.match(css, /mix-blend-mode:\s*normal/)
  assert.match(css, /transition:\s*none !important/)
  assert.match(readFileSync(new URL('../src/shared/theme/ThemeProvider.tsx', import.meta.url), 'utf8'), /theme-transition\.css/)
})

test('the circle starts at the pointer, or at the button center for a keyboard activation', () => {
  const dom = createMarkdownDom()
  window.innerWidth = 1000
  window.innerHeight = 800
  const button = document.createElement('button')
  button.getBoundingClientRect = () => ({ left: 100, top: 200, width: 80, height: 40, right: 180, bottom: 240, x: 100, y: 200, toJSON() { return {} } })
  assert.equal(themeRevealOrigin(button, { clientX: 250, clientY: 400, detail: 1 }), '25% 50%')
  assert.equal(themeRevealOrigin(button, { clientX: 0, clientY: 0, detail: 0 }), '14% 27.5%')
  assert.equal(themeRevealOrigin(button, { clientX: 5000, clientY: -20, detail: 1 }), '100% 0%')
  dom.close()
})

test('a reveal commits inside the snapshot callback and a second click does not start another one', async () => {
  const dom = createMarkdownDom()
  const calls: Array<() => void> = []
  let resolveFinished = () => {}
  const finished = new Promise<void>(resolve => { resolveFinished = resolve })
  document.startViewTransition = ((update: () => void) => {
    calls.push(update)
    update()
    return { finished, ready: finished, updateCallbackDone: finished, types: new Set(), skipTransition() {} }
  }) as typeof document.startViewTransition
  let applied = 0
  revealTheme('25% 50%', () => { applied += 1 })
  assert.equal(applied, 1)
  assert.equal(calls.length, 1)
  assert.equal(document.documentElement.dataset.themeVt, 'circle')
  assert.equal(document.documentElement.style.getPropertyValue('--theme-vt-origin'), '25% 50%')
  revealTheme('10% 10%', () => { applied += 1 })
  assert.equal(applied, 2)
  assert.equal(calls.length, 1)
  assert.equal(document.documentElement.style.getPropertyValue('--theme-vt-origin'), '25% 50%')
  resolveFinished()
  await finished
  assert.equal(document.documentElement.dataset.themeVt, undefined)
  assert.equal(document.documentElement.style.getPropertyValue('--theme-vt-origin'), '')
  dom.close()
})

test('reduced motion, a missing API, and a failed API still switch immediately', () => {
  const dom = createMarkdownDom()
  let applied = 0
  const apply = () => { applied += 1 }
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false }, onchange: null })) as typeof window.matchMedia
  document.startViewTransition = () => { throw new Error('should not run') }
  revealTheme('50% 50%', apply)
  assert.equal(applied, 1)
  assert.equal(document.documentElement.dataset.themeVt, undefined)

  window.matchMedia = (() => ({ matches: false, media: '', addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false }, onchange: null })) as typeof window.matchMedia
  delete (document as { startViewTransition?: unknown }).startViewTransition
  revealTheme('50% 50%', apply)
  assert.equal(applied, 2)

  document.startViewTransition = () => { throw new Error('busy') }
  revealTheme('40% 60%', apply)
  assert.equal(applied, 3)
  assert.equal(document.documentElement.dataset.themeVt, undefined)
  assert.equal(document.documentElement.style.getPropertyValue('--theme-vt-origin'), '')
  dom.close()
})

test('appearance buttons reveal from the click and the new theme is on the root before the snapshot returns', async (t) => {
  const dom = createMarkdownDom()
  const window = document.defaultView! as Window & typeof globalThis
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'Document', 'ShadowRoot', 'SVGElement', 'PointerEvent', 'NodeList', 'Element']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
  const writes: unknown[] = []
  const host = { kind: 'browser', getPrefs: async () => ({}), setPrefs: async (patch: unknown) => { writes.push(patch); return patch } }
  const stub = (name: string) => ({ [name]: () => null })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'sonner': { toast: { error() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    '@/services/host': { host },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ saveDisplay: async () => {} }) },
    '@/shared/i18n': { LOCALES: [{ value: 'zh-CN', label: '简体中文' }], setLocale() {} },
    '@/shared/errors': { errorMessage: String },
    '@/features/browser-control/BrowserControl': stub('BrowserConnectionSettings'),
    './shared': { RefreshResources: () => null, useSettingsData: () => ({ config: null }) },
    './sections/AboutSection': stub('AboutSection'),
    './sections/AccountSection': stub('AccountSection'),
    './sections/BillingSection': { BillingSection: () => null, BillingRefresh: () => null },
    './sections/DiagnosticsSection': stub('DiagnosticsSection'),
    './sections/ExpertsSection': stub('ExpertsSection'),
    './sections/LinuxDesktopEntrySection': stub('LinuxDesktopEntrySection'),
    './sections/ModelsSection': stub('ModelsSection'),
    './sections/RulesSection': stub('RulesSection'),
    './sections/ShortcutsSection': stub('ShortcutsSection'),
    './sections/SkillsSection': stub('SkillsSection'),
    './sections/ToolsSection': stub('ToolsSection'),
    './sections/UpdatesSection': stub('UpdatesSection'),
  })
  const { usePrefs } = loader.load(loader.source('shared/prefs/store.ts'))
  const { ThemeProvider } = loader.load(loader.source('shared/theme/ThemeProvider.tsx'))
  const { SettingsSection } = loader.load(loader.source('pages/settings/SettingsSection.tsx'))
  await usePrefs.getState().hydrate()
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.close()
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : delete (globalThis as any)[name])
  })
  await act(async () => root.render(createElement(ThemeProvider, null, createElement(SettingsSection, { section: 'appearance' }))))

  window.innerWidth = 200
  window.innerHeight = 100
  let seen = ''
  let calls = 0
  let resolveFinished = () => {}
  const finished = new Promise<void>(resolve => { resolveFinished = resolve })
  document.startViewTransition = ((update: () => void) => {
    calls += 1
    update()
    seen = `${document.documentElement.classList.contains('dark')} ${document.documentElement.dataset.theme ?? ''}`
    return { finished, ready: finished, updateCallbackDone: finished, types: new Set(), skipTransition() {} }
  }) as typeof document.startViewTransition
  const current = [...container.querySelectorAll('button')].find(button => button.textContent === 'settings.appearance.system')!
  const dark = [...container.querySelectorAll('button')].find(button => button.textContent === 'settings.appearance.dark')!
  await act(async () => current.click())
  assert.equal(calls, 0, 'the current theme does not replay the reveal')
  assert.equal(writes.length, 0)
  await act(async () => dark.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 40, clientY: 30, detail: 1 })))
  assert.equal(calls, 1)
  assert.equal(seen, 'true ', 'the dark class is on the root before the snapshot callback returns')
  assert.equal(document.documentElement.style.getPropertyValue('--theme-vt-origin'), '20% 30%')
  assert.deepEqual(writes.at(-1), { theme: 'dark' })
  resolveFinished()
  await finished
  assert.equal(document.documentElement.dataset.themeVt, undefined)
})
