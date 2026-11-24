/**
 * [INPUT]: 依赖工作台壳、真实面板注册、品牌 hook、注入的账号恢复存储、连接器目录和 DOM 替身。
 * [OUTPUT]: 验证画布入口随远程能力协商更新且不影响本机，验证创建中与普通会话交接共用稳定圆角容器、工作区开关保留草稿，首页/设计会话不重复套框，标题同步。
 * [POS]: 工作台组合层回归；普通任务注入四工具导航且终端仅显式切换时创建；会话、退出弹窗与原生视图由替身隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import * as icons from '@hugeicons/core-free-icons'
import { create } from 'zustand'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'
import type { ClientContext } from '@agentclientprotocol/sdk'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  localStorage: dom.window.localStorage,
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
let sessionId = 's'
let creatingId = ''
let designSession = false
let remote = false
let workspaceTool = 'browser'
const enabledCanvases: string[] = []
let terminalIntents = 0
const terminalScopes: unknown[] = []
const canvasEntryLoader = createSourceLoader({
  'react-i18next': fakeTranslation(),
  '@monkeyai/ui/components/button': { Button: (props: React.ComponentProps<'button'>) => React.createElement('button', props) },
  './WorkbenchPanels': { WorkbenchIcon: () => null },
})
const { WorkspaceCanvasEntry } = canvasEntryLoader.load(canvasEntryLoader.source('features/workspace/WorkspaceCanvasEntry.tsx'))
const Wrapper = ({ children }: React.PropsWithChildren) => React.createElement('div', null, children)
const Empty = () => null
const recoverySettings = create(() => ({ config: null, syncNow: async () => {} }))
const brandingAuth = create(() => ({ account: { server: { kind: 'private' as const, url: 'https://a.invalid' } } }))
const brandingLoader = createSourceLoader({
  '@/entities/branding/oem': { oemBrand: () => ({ acceptBrandOverride: true }) },
  'react-i18next': fakeTranslation(),
  '@/entities/account/store': { useAuth: brandingAuth },
  '@/services/host': { host: { getBranding: async ({ url }: { url: string }) => ({ productName: url === 'https://a.invalid' ? '百智办公' : '另一产品', workspaceName: '团队' }) } },
})
const hostFeatures = { browserControl: true }
// 偏好可改、写入可查：侧栏宽度那条测试要看壳层读了什么、存了什么
const prefWrites: Record<string, unknown>[] = []
const prefs: Record<string, unknown> = { sidebarOpen: true, hydrated: true, workspaceChatSide: 'left', workspaceChatWidth: 420, update(patch: Record<string, unknown>) { prefWrites.push(patch); Object.assign(prefs, patch) } }
let sidebarProps: { onResize?: (width: number) => void } = {}
const dependencies: Record<string, unknown> = {
  '@hugeicons/core-free-icons': icons,
  '@/services/host': { host: { features: hostFeatures, browser: {} }, windowTarget: () => remote ? { transport: 'relay' } : null },
  react: React,
  'react-dom': require('react-dom'),
  'react/jsx-runtime': require('react/jsx-runtime'),
  'react-resizable-panels': panels,
  'react-router': { useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams(), () => {}], useMatch: (pattern: string) => { assert.equal(pattern, '/sessions/creating/:id'); return creatingId ? { params: { id: creatingId } } : null }, Outlet: SessionRoute },
  '@/features/schedules/data': { useScheduleSupport: () => false },
  '@/pages/SchedulesPage': { ScheduleRail: Empty, ScheduleNotifications: Empty },
  // Provider 替身只保留 style：侧栏宽度是以 CSS 变量传下去的
  '@monkeyai/ui/components/sidebar': { SidebarProvider: ({ children, style }: React.PropsWithChildren<{ style?: React.CSSProperties }>) => React.createElement('div', { 'data-shell': true, style }, children), SidebarInset: Wrapper },
  '@/features/auth/AccountRecovery': { AccountRecovery: ({ settings }: { settings: unknown }) => { assert.equal(settings, recoverySettings); return null } },
  '@/features/settings/store': { useSettings: recoverySettings },
  '@/features/settings/useLocalized': { useLocalizedConfig: () => null },
  '@/features/auth/LogoutDialog': { LogoutDialog: Empty },
  '@/features/pairing/PhonePairingHost': { PhonePairingHost: Empty },
  '@/shared/errors': { errorMessage: (error: Error) => error.message },
  '@/features/workspace/WorkbenchPanels': { WorkbenchPanels: ({ renderPanel, renderNavigation }: { renderPanel: (tool: string, active: boolean) => React.ReactNode; renderNavigation?: (tool: string) => React.ReactNode }) => React.createElement('div', null, renderNavigation?.(workspaceTool), renderPanel(workspaceTool, true)) },
  '@/features/workspace/DesignSurfaceNavigation': { DesignSurfaceNavigation: ({ active, onCanvas, onBrowser, onWorkspace }: any) => React.createElement('nav', { 'data-navigation': active },
    React.createElement('button', { 'data-tool': 'canvas', onClick: onCanvas }),
    React.createElement('button', { 'data-tool': 'browser', onClick: onBrowser }),
    ...['files', 'terminal'].map(tool => React.createElement('button', { key: tool, 'data-tool': tool, onClick: () => onWorkspace(tool) }))) },
  '@monkeyai/ui/hooks/use-mobile': { useIsMobile: () => false },
  '@/features/workspace/WorkspaceCanvasEntry': { WorkspaceCanvasEntry },
  '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
  '@/pages/settings/SettingsDialog': { SettingsDialog: Empty },
  '@/pages/settings/sections/ConnectorSetupDialog': { ConnectorSetupDialog: Empty },
  '@/shared/prefs/store': { usePrefs: Object.assign((select: any) => select(prefs), { getState: () => prefs }) },
  '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
  '@/entities/branding/useBranding': brandingLoader.load(brandingLoader.source('entities/branding/useBranding.ts')),
  './GlobalHotkeys': { GlobalHotkeys: Empty },
  './SearchDialog': { SearchDialog: Empty },
  '@/features/sessions/OperationRecovery': { OperationRecovery: Empty },
  '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible, available: true, toggle() {}, scope: { accountId: 'account', sessionId }, panels: [workspaceTool], replaceTool(_from: string, to: string) { workspaceTool = to }, closeTool() {}, reorder() {}, view: { tab: 'files' } }) },
  '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => React.createElement('div', { 'data-browser-control': true }) },
  '@/features/sessions/store': { useSessions: Object.assign((select: any) => select({ ready: true, sessions: [], views: { s: { cwd: '/project', files: [], design: designSession ? { designType: 'image' } : undefined } } }), { getState: () => ({ setExpert: async (_id: string, expert: string) => { enabledCanvases.push(expert) } }) }) },
  './AppSidebar': { AppSidebar: (props: typeof sidebarProps) => { sidebarProps = props; return null } },
  './useSidebarPreview': brandingLoader.load(brandingLoader.source('app/shell/useSidebarPreview.ts')),
  './WindowDeviceLabel': { useWindowDevice: () => ({ name: '', platform: 'darwin', online: false }), WindowDeviceLabel: Empty },
  '@/features/workspace/FileTitleTabs': { FilePaneAnchor: React.createContext(undefined), FileTitleTabs: Empty },
  '@/features/workspace/PanelTitlebar': { BrowserPaneAnchor: React.createContext(undefined), TerminalPaneAnchor: React.createContext(undefined), ToolTitleTarget: React.createContext(null), LocalTabHosts: React.createContext({}), usePanelTabLayout: () => ({}) },
  './SessionTabs': { SessionTabs: Empty },
  '@/features/workspace/WorkspacePanel': { WorkspacePanel: ({ browserControl }: { browserControl?: React.ReactNode }) => React.createElement('div', null, 'Workspace', browserControl) },
  '@/features/updates/UpdateNotice': { UpdateNotice: Empty },
  '@/features/sessions/SessionNotifications': { SessionNotifications: Empty },
}
const toolsLoader = createSourceLoader({
  ...dependencies,
  './WorkbenchPanels': dependencies['@/features/workspace/WorkbenchPanels'],
  './DesignSurfaceNavigation': dependencies['@/features/workspace/DesignSurfaceNavigation'],
  './store': { useWorkspacePanel: (select: (state: { views: object }) => unknown) => select({ views: {} }) },
})
dependencies['@/features/workspace/WorkbenchTools'] = toolsLoader.load(toolsLoader.source('features/workspace/WorkbenchTools.tsx'))
const layoutLoader = createSourceLoader({ ...dependencies, '@/shared/session-ui-state': toolsLoader.load(toolsLoader.source('shared/session-ui-state.ts')) })
dependencies['@/features/workspace/SessionWorkspace'] = layoutLoader.load(layoutLoader.source('features/workspace/SessionWorkspace.tsx'))
const sessionToolsLoader = createSourceLoader({
  ...dependencies,
  '@/services/design': { onDesignNotification: () => () => {} },
  '@/features/workspace/BrowserPane': { BrowserPane: () => React.createElement('div', null, 'Design browser') },
  './DesignBrowserSurface': { DesignBrowserSurface: Empty },
})
const { SessionTools } = sessionToolsLoader.load(sessionToolsLoader.source('pages/SessionTools.tsx'))
const { clientCapabilityWrites } = sessionToolsLoader.load(sessionToolsLoader.source('services/acp/capability-writes.ts')) as typeof import('../src/services/acp/capability-writes.ts')
function SessionRoute() {
  const { WorkspaceToolsPortal } = dependencies['@/features/workspace/SessionWorkspace'] as { WorkspaceToolsPortal: React.ComponentType<React.PropsWithChildren> }
  const context = (dependencies['@/features/workspace/useContextPanel'] as any).useContextPanel()
  return React.createElement(React.Fragment, null, React.createElement('textarea', { defaultValue: 'Draft' }),
    sessionId && React.createElement(WorkspaceToolsPortal, null, React.createElement(SessionTools, {
      sessionId, scope: context.scope, navigation: null, cwd: '/project', files: [], design: designSession && !remote,
      panels: context.panels, onOpenPanel() {}, onReplacePanel: context.replaceTool, onClosePanel() {}, onReorder() {},
      onEnableCanvas: async () => { enabledCanvases.push('monkeyai-design') },
    }))
  )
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

test('canvas activation follows remote negotiation and permission changes without blocking local activation', async t => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  visible = true; sessionId = 's'; designSession = false; remote = true; workspaceTool = 'canvas'
  t.after(async () => { remote = false; workspaceTool = 'browser'; enabledCanvases.length = 0; await React.act(async () => root.unmount()); clientCapabilityWrites.detach(); container.remove() })
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  const button = container.querySelector<HTMLButtonElement>('.workbench-canvas-entry button')!
  assert.equal(button.disabled, true)
  assert.match(container.textContent!, /design.remoteUnavailable/)
  await React.act(async () => button.click())
  assert.deepEqual(enabledCanvases, [])
  const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay' as const, name: '远程测试设备' }
  const agent = {} as ClientContext
  const endpoint = { target, httpBase: 'https://relay.test/proxy/', token: 'test', scopes: ['session:read', 'session:control', 'files:read', 'files:write'] }
  const support = { version: 2, maxBytes: protocol.CAPABILITY_WRITE_MAX_BYTES }
  const operations = { version: 1, methods: [protocol.CAPABILITY_INVOKE_METHOD] }
  await React.act(async () => clientCapabilityWrites.attach(agent, endpoint, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(button.disabled, false, '已挂载的入口随协商结果开放，不依赖重新打开面板')
  await React.act(async () => button.click())
  assert.deepEqual(enabledCanvases.splice(0), ['monkeyai-design'])
  await React.act(async () => clientCapabilityWrites.attach(agent, { ...endpoint, scopes: endpoint.scopes.filter(scope => scope !== 'files:write') }, support, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(button.disabled, true, '重连后缺少写权限仍禁用')
  await React.act(async () => clientCapabilityWrites.attach(agent, endpoint, undefined, operations, { servers: ['monkeyai-design','monkeyai-design-write'] }))
  assert.equal(button.disabled, true, '旧运行时未声明能力仍禁用')
  remote = false
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.equal(button.disabled, false)
  await React.act(async () => button.click())
  assert.deepEqual(enabledCanvases, ['monkeyai-design'])
})

test('ordinary task navigation replaces the current panel and only explicit terminal selection creates intent', async t => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  visible = true; sessionId = 's'; designSession = false; remote = false; workspaceTool = 'files'
  terminalIntents = 0; terminalScopes.length = 0
  t.after(async () => { visible = false; workspaceTool = 'browser'; await React.act(async () => root.unmount()); container.remove() })
  const render = () => React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  await render()
  assert.equal(container.querySelectorAll('[data-navigation] button').length, 4)
  assert.equal(terminalIntents, 0)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-tool="files"]')!.click())
  await render()
  assert.equal(container.querySelector('[data-navigation]')!.getAttribute('data-navigation'), 'files')
  assert.equal(terminalIntents, 0)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-tool="terminal"]')!.click())
  await render()
  assert.equal(terminalIntents, 0, '导航交换尚未打开的终端不在这一层创建，显式打开才产生创建意图')
  assert.deepEqual(terminalScopes, [])
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-tool="terminal"]')!.click())
  assert.equal(terminalIntents, 0, '重复点当前终端不重复创建')
})

test('application content stays below an expanded sidebar', () => {
  const styles = readFileSync(new URL('../src/app/styles.css', import.meta.url), 'utf8')
  assert.match(styles, /\.app-viewport\s*\{[^}]*isolation:\s*isolate/s)
})

for (const initiallyVisible of [false, true]) {
  test(`shared layout preserves conversation through repeated workspace toggles (initially ${initiallyVisible ? 'open' : 'closed'})`, async (t) => {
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
    const layout = () => ({ hidden: container.querySelector<HTMLElement>('.session-workspace-tools')!.hidden, width: container.querySelector<HTMLElement>('.session-workspace-chat')!.style.width })
    await render(initiallyVisible)
    assert.equal(layout().hidden, !initiallyVisible)
    assert.ok(container.querySelector('.session-workspace'), '普通会话始终使用完整外层面板')
    assert.equal(Boolean(container.querySelector('.session-workspace.is-workbench-empty')), !initiallyVisible)
    assert.equal(Boolean(container.querySelector('.workspace-chat-dock')), initiallyVisible)
    const card = container.querySelector('.session-workspace-chat')!
    assert.ok(card)
    const draft = container.querySelector('textarea')!
    draft.value = 'Keep this unsent message'
    for (let i = 0; i < 3; i++) {
      await render(false)
      assert.equal(layout().hidden, true)
      assert.ok(container.querySelector('.session-workspace.is-workbench-empty'))
      assert.equal(container.querySelector('.session-workspace-chat'), card, '关闭工作区不替换对话外层容器')
      assert.equal(container.querySelector('.workspace-chat-dock'), null)
      await render(true)
      assert.equal(layout().hidden, false)
      assert.ok(container.querySelector('.session-workspace'))
      assert.equal(container.querySelector('.session-workspace.is-workbench-empty'), null)
      assert.equal(container.querySelector('.session-workspace-chat'), card)
      assert.ok(container.querySelector('.workspace-chat-dock'))
      const separator = container.querySelector('[role="separator"]')!
      await React.act(async () => separator.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
      const resized = layout()
      assert.ok(Number.parseInt(resized.width) >= 320, 'the conversation keeps a valid user width')
      await render(true)
      assert.deepEqual(layout(), resized, 'ordinary updates must preserve the user’s split')
      assert.equal(container.querySelector('textarea'), draft, 'toggling must not remount the conversation')
      assert.equal(draft.value, 'Keep this unsent message')
    }
    await render(false)
    assert.equal(layout().hidden, true)
  })
}

test('创建中页面与真实会话共用圆角容器，交接时不改变外框', async t => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  sessionId = ''
  creatingId = 'pending'
  designSession = false
  visible = false
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    sessionId = 's'
    creatingId = ''
  })
  const render = () => React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  await render()
  const stage = container.querySelector('.session-workspace.is-workbench-empty')
  const card = container.querySelector('.session-workspace-chat')
  assert.ok(stage, '创建中页面也使用正式对话的边距')
  assert.ok(card, '创建中页面也使用正式对话的圆角外框')
  assert.equal(container.querySelector('.workspace-chat-dock'), null, '创建中不显示工作区抓手')
  const content = container.querySelector('textarea')
  creatingId = ''
  sessionId = 's'
  await render()
  assert.equal(container.querySelector('.session-workspace.is-workbench-empty'), stage)
  assert.equal(container.querySelector('.session-workspace-chat'), card, '交接只替换页面，不替换外框')
  assert.equal(container.querySelector('textarea'), content)
})

for (const kind of ['home', 'design'] as const) {
  test(`${kind} uses the expected shared frame without nesting another frame`, async t => {
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    sessionId = kind === 'home' ? '' : 's'
    designSession = kind === 'design'
    visible = false
    t.after(async () => {
      await React.act(async () => root.unmount())
      container.remove()
      sessionId = 's'
      designSession = false
    })
    await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
    assert.equal(container.querySelectorAll('.session-workspace').length, kind === 'design' ? 1 : 0)
    assert.equal(container.querySelectorAll('.session-workspace-chat').length, kind === 'design' ? 1 : 0)
    assert.equal(container.querySelector('.workspace-chat-dock'), null)
    assert.ok(container.querySelector('textarea'), '页面内容仍存在')
  })
}

for (const isRemote of [false, true]) {
  test(`design workspace uses ${isRemote ? 'the history side panel remotely' : 'the main design surface locally'}`, async t => {
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    sessionId = 's'
    designSession = true
    remote = isRemote
    visible = true
    t.after(async () => {
      await React.act(async () => root.unmount())
      container.remove()
      designSession = false
      remote = false
      visible = false
    })
    await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
    assert.equal(container.querySelectorAll('.session-workspace').length, 1, '本机和远程都只有一个工作区')
    assert.equal(container.querySelector('.session-workspace-tools')!.textContent!.includes('Workspace'), isRemote, '远程使用普通工具内容，本机设计由页面注入')
    assert.ok(container.querySelector('.session-workspace-chat'))
    assert.ok(container.querySelector('textarea'), '设计页不能随工作区切换卸载')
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
  assert.ok(container.querySelector('.session-workspace-tools'))
  assert.equal(container.querySelector('[data-browser-control]'), null)
  hostFeatures.browserControl = true
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.ok(container.querySelector('[data-browser-control]'))
})

test('侧栏宽度偏好写进 --sidebar-width，手柄拖完的宽度存回偏好', async t => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { delete prefs.sidebarWidth; prefWrites.length = 0; await React.act(async () => root.unmount()); container.remove() })
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  const shell = container.querySelector<HTMLElement>('[data-shell]')!
  assert.equal(shell.style.getPropertyValue('--sidebar-width'), '', '没拖过时不设宽度，组件用默认值')
  assert.equal(shell.style.getPropertyValue('--sidebar-width-icon'), 'var(--compact-rail-width, 3.75rem)')
  // 手柄松手：壳层把像素宽度存进偏好，再以 CSS 变量应用回来
  sidebarProps.onResize!(333)
  assert.deepEqual(prefWrites.at(-1), { sidebarWidth: 333 })
  prefs.sidebarWidth = 333
  await React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  assert.equal(shell.style.getPropertyValue('--sidebar-width'), '333px')
})

test('ordinary and design sessions retain the same frame, draft and chosen docking side', async t => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  sessionId = 's'; visible = true; remote = false; designSession = false
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); designSession = false; visible = false })
  const render = () => React.act(async () => root.render(React.createElement(module.exports.AppShell)))
  await render()
  const frame = container.querySelector('.session-workspace')!, chat = container.querySelector('.session-workspace-chat')!
  const draft = container.querySelector('textarea')!; draft.value = '切换专家后保留'
  for (const [key, side] of [['ArrowUp', 'top'], ['ArrowRight', 'right'], ['ArrowDown', 'bottom'], ['ArrowLeft', 'left']]) {
    await React.act(async () => container.querySelector<HTMLButtonElement>('.workspace-chat-dock-handle')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })))
    for (const design of [true, false]) {
      designSession = design
      await render()
      assert.equal(container.querySelector('.session-workspace'), frame)
      assert.equal(container.querySelector('.session-workspace-chat'), chat)
      assert.ok(frame.classList.contains('is-chat-' + side))
      assert.equal(container.querySelector('textarea'), draft)
      assert.equal(draft.value, '切换专家后保留')
    }
  }
})

test('legacy docking migrates once into account-scoped state and keeps width separate from height', async t => {
  const { SessionWorkspace } = dependencies['@/features/workspace/SessionWorkspace'] as { SessionWorkspace: React.ComponentType<any> }
  localStorage.setItem('monkeyai.session-ui.legacy', JSON.stringify({ designChatSide: 'top', designChatWidth: 504, designChatHeight: 360 }))
  localStorage.setItem('monkeyai.session-ui.other:legacy', JSON.stringify({ workspaceChatSide: 'right', workspaceChatWidth: 380, workspaceChatHeight: 280 }))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); for (const key of ['legacy', 'a:legacy', 'other:legacy']) localStorage.removeItem('monkeyai.session-ui.' + key) })
  const render = (accountId: string) => React.act(async () => root.render(React.createElement(SessionWorkspace, { scope: { accountId, sessionId: 'legacy' }, visible: true, tools: '工具' }, React.createElement('textarea'))))
  await render('a')
  assert.ok(container.querySelector('.session-workspace.is-chat-top'))
  assert.equal(container.querySelector<HTMLElement>('.session-workspace-chat')!.style.height, '360px')
  const migrated = JSON.parse(localStorage.getItem('monkeyai.session-ui.a:legacy')!)
  assert.deepEqual(migrated, { workspaceChatSide: 'top', workspaceChatWidth: 504, workspaceChatHeight: 360 })
  await render('other')
  assert.ok(container.querySelector('.session-workspace.is-chat-right'))
  assert.equal(container.querySelector<HTMLElement>('.session-workspace-chat')!.style.width, '380px')
  await render('a')
  assert.ok(container.querySelector('.session-workspace.is-chat-top'))
  assert.equal(container.querySelector<HTMLElement>('.session-workspace-chat')!.style.height, '360px')
})
