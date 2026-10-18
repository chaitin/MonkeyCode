/**
 * [INPUT]: 依赖工作台壳、真实面板注册、品牌 hook 与 DOM 替身。
 * [OUTPUT]: 验证面板切换保留草稿，普通任务工作区分块，侧栏未挂载时标题仍跟随账号。
 * [POS]: 工作台组合层回归；会话与原生视图由替身隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { create } from 'zustand'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  DOMRect: dom.window.DOMRect,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
// JSDOM has no geometry or ResizeObserver; keep the real React lifecycle and panel registration.
Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', { get: () => 1000 })
Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { get: () => 800 })
dom.window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
after(() => {
  dom.window.close()
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})
const { createRoot } = await import('react-dom/client')
const panels = await import('react-resizable-panels')
let visible = false
const Wrapper = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
const Empty = () => null
const brandingAuth = create(() => ({ account: { server: { kind: 'private' as const, url: 'https://a.invalid' } } }))
const brandingLoader = createSourceLoader({
  'react-i18next': fakeTranslation(),
  '@/entities/account/store': { useAuth: brandingAuth },
  '@/services/host': { host: { getBranding: async ({ url }: { url: string }) => ({ productName: url === 'https://a.invalid' ? '百智办公' : '另一产品', workspaceName: '团队' }) } },
})
const hostFeatures = { browserControl: true }
const dependencies: Record<string, unknown> = {
  '@/services/host': { host: { features: hostFeatures } },
  react: React,
  'react/jsx-runtime': require('react/jsx-runtime'),
  'react-resizable-panels': panels,
  'react-router': { useNavigate: () => () => {}, Outlet: () => React.createElement('textarea', { defaultValue: 'Draft' }) },
  '@monkeyai/ui/components/sidebar': { SidebarProvider: Wrapper, SidebarInset: Wrapper },
  '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
  '@/pages/settings/SettingsDialog': { SettingsDialog: Empty },
  '@/pages/settings/sections/ConnectorSetupDialog': { ConnectorSetupDialog: Empty },
  '@/shared/prefs/store': { usePrefs: (select: any) => select({ sidebarOpen: true, update() {} }) },
  '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
  '@/entities/branding/useBranding': brandingLoader.load(brandingLoader.source('entities/branding/useBranding.ts')),
  './GlobalHotkeys': { GlobalHotkeys: Empty },
  '@/features/sessions/OperationRecovery': { OperationRecovery: Empty },
  '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible, available: true, toggle() {}, scope: { accountId: 'account', sessionId: 's' }, view: { tab: 'files' } }) },
  '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => React.createElement('div', { 'data-browser-control': true }) },
  '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true, sessions: [], views: { s: { cwd: '/project', files: [] } } }) },
  './AppSidebar': { AppSidebar: Empty },
  './WorkspaceChatDock': { WorkspaceChatDock: Empty },
  '@/features/workspace/WorkspacePanel': { WorkspacePanel: ({ browserControl }: { browserControl?: React.ReactNode }) => React.createElement('div', null, 'Workspace', browserControl) },
  '@/features/updates/UpdateNotice': { UpdateNotice: Empty },
  '@/features/sessions/SessionNotifications': { SessionNotifications: Empty },
}
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/app/shell/AppShell.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const module = { exports: {} as { AppShell: React.ComponentType } }
new Function('require', 'exports', 'module', code)(
  (id: string) => {
    if (id === '@monkeyai/protocol') return protocol
    assert.ok(id in dependencies, 'Unexpected dependency: ' + id)
    return dependencies[id]
  },
  module.exports,
  module,
)

test('application content stays below an expanded sidebar', () => {
  const styles = readFileSync(new URL('../src/app/styles.css', import.meta.url), 'utf8')
  assert.match(styles, /\.app-viewport\s*\{[^}]*isolation:\s*isolate/s)
})

for (const initiallyVisible of [false, true]) {
  test(`real panel registration supports repeated workspace toggles (initially ${initiallyVisible ? 'open' : 'closed'})`, async (t) => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    t.after(async () => {
      await React.act(async () => root.unmount())
      container.remove()
    })
    const render = async (next: boolean) => {
      visible = next
      await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(module.exports.AppShell))))
    }
    const layout = () => Object.fromEntries([...container.querySelectorAll<HTMLElement>('[data-panel]')].map((panel) => [panel.id, Number(panel.style.flexGrow)]))
    await render(initiallyVisible)
    assert.deepEqual(layout(), initiallyVisible ? { conversation: 40, workspace: 60 } : { conversation: 100 })
    assert.equal(Boolean(container.querySelector('.workspace-stage')), initiallyVisible)
    const draft = container.querySelector('textarea')!
    draft.value = 'Keep this unsent message'
    for (let i = 0; i < 3; i++) {
      await render(false)
      assert.deepEqual(layout(), { conversation: 100 })
      assert.equal(container.querySelector('.workspace-stage'), null)
      await render(true)
      assert.deepEqual(layout(), { conversation: 40, workspace: 60 })
      assert.ok(container.querySelector('.workspace-stage'))
      const separator = container.querySelector('[role="separator"]')!
      await React.act(async () => separator.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
      const resized = layout()
      assert.ok(resized.workspace > 60, 'the workspace can still be resized by the user')
      await render(true)
      assert.deepEqual(layout(), resized, 'ordinary updates must preserve the user’s split')
      assert.equal(container.querySelector('textarea'), draft, 'toggling must not remount the conversation')
      assert.equal(draft.value, 'Keep this unsent message')
    }
    await render(false)
    assert.deepEqual(layout(), { conversation: 100 })
  })
}

test('侧栏内容未挂载时，工作台标题仍随账号服务器切换', async t => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  document.title = 'MonkeyAI'
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.equal(document.title, '百智办公 · 团队')
  await React.act(async () => { brandingAuth.setState({ account: { server: { kind: 'private', url: 'https://b.invalid' } } }) })
  assert.equal(document.title, '另一产品 · 团队')
})


test('关闭浏览器控制能力时保留工作区而不挂载控制面板', async t => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  visible = true
  t.after(async () => { hostFeatures.browserControl = true; await React.act(async () => root.unmount()); container.remove() })
  hostFeatures.browserControl = false
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.ok(container.querySelector('[data-panel-id="workspace"], #workspace'))
  assert.equal(container.querySelector('[data-browser-control]'), null)
  hostFeatures.browserControl = true
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.ok(container.querySelector('[data-browser-control]'))
})
