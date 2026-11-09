/**
 * [INPUT]: 真实 BrowserPane、React 生命周期和保留原生页面的宿主替身。
 * [OUTPUT]: 验证真实标签的键盘切换与数量上限、当前标签导航、前台链接选中、原生关闭及恢复合并，不刷新用户页面。
 * [POS]: 浏览器面板状态恢复回归；不访问用户账号或外部网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { browserUrl, type BrowserState, type BrowserTarget, type BrowserWorkspaceState, type WorkspaceScope } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }
  const pages = new Map<string, BrowserState>()
  const listeners = new Set<(state: BrowserState) => void>()
  const navigations: Array<{ tabId: string; url: string; navigationId?: number }> = []
  let selected = 'main'
  const key = (target: BrowserTarget) => JSON.stringify([target.accountId, target.sessionId, target.tabId ?? 'main'])
  const read = (target: BrowserTarget) => {
    let page = pages.get(key(target))
    if (!page) { page = { ...target, tabId: target.tabId ?? 'main', url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false }; pages.set(key(target), page) }
    return page
  }
  const saved = (target: WorkspaceScope): BrowserWorkspaceState => ({ tabs: [...pages.values()].filter(page => page.accountId === target.accountId && page.sessionId === target.sessionId).map(page => structuredClone(page)), activeTabId: selected })
  let restore: (target: WorkspaceScope) => Promise<BrowserWorkspaceState> = async target => saved(target)
  const browser = {
    restore: (target: WorkspaceScope) => restore(target),
    navigate: async (target: BrowserTarget, url: string, navigationId?: number) => {
      navigations.push({ tabId: target.tabId ?? 'main', url, navigationId })
      const page = read(target)
      Object.assign(page, { url, title: url === 'about:blank' ? '' : 'Admin' })
      if (navigationId !== undefined) page.navigation = { id: navigationId, url }
      return structuredClone(page)
    },
    show: async (target: BrowserTarget) => { selected = target.tabId ?? 'main'; return structuredClone(read(target)) },
    hide: async () => {}, close: async (target: BrowserTarget) => { pages.delete(key(target)) },
    action: async () => { throw new Error('restoration must not reload') },
    capture: async () => '', chromeProfile: async () => ({ available: false }),
    onState: (listener: (state: BrowserState) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    onFocusAddress: () => () => {},
  }
  type ViewportProps = { identity: string; active: boolean; show(bounds: object): Promise<BrowserState>; onShown(state: BrowserState): void; hide(): Promise<void>; children?: React.ReactNode }
  function Viewport(props: ViewportProps) {
    const callbacks = React.useRef(props); callbacks.current = props
    React.useEffect(() => {
      if (!props.active) return
      let current = true
      void callbacks.current.show({ x: 0, y: 0, width: 600, height: 400 }).then(state => { if (current) callbacks.current.onShown(state) })
      return () => { current = false; void callbacks.current.hide() }
    }, [props.active, props.identity])
    return React.createElement('div', { 'data-native-active': String(props.active) }, props.children)
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success() {}, error() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuTrigger: ({ render, children }: { render?: React.ReactElement; children?: React.ReactNode }) => render ? React.cloneElement(render, {}, children) : React.createElement('button', null, children),
      DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuItem: ({ children, onClick, disabled }: { children?: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { type: 'button', disabled, onClick }, children),
    },
    '@monkeyai/host-bridge': { browserUrl },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: (error: unknown) => String(error) },
    './NativeViewport': { NativeViewport: Viewport },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  let root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  type Props = { scope?: WorkspaceScope; active?: boolean; navigation?: { id: number; url: string } | null }
  const render = async (props: Props = {}) => { await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, navigation: null, ...props }))) }
  return { scope, pages, navigations, container, render, saved,
    address: () => container.querySelector<HTMLInputElement>('[aria-label="workspace.browser.address"]')!,
    restoreWith: (fn: typeof restore) => { restore = fn },
    remount: async (props: Props = {}) => { await React.act(async () => root.unmount()); root = createRoot(container); await render(props) },
    emit: async (target: BrowserTarget, url: string, activate = false) => {
      const page = read(target); page.url = url
      await React.act(async () => { for (const listener of listeners) listener({ ...structuredClone(page), activate }) })
    },
    closed: async (...targets: BrowserTarget[]) => {
      const events = targets.map(target => ({ ...read(target), closed: true }))
      for (const target of targets) pages.delete(key(target))
      await React.act(async () => { for (const event of events) for (const listener of listeners) listener(event) })
    },
  }
}

test('reopening a remounted browser restores the live page without replaying its old navigation', async t => {
  const f = await fixture(t)
  const navigation = { id: 1, url: 'https://example.test/admin' }
  await f.render({ navigation })
  await f.emit(f.scope, 'https://example.test/admin/unsaved-form')
  assert.equal(f.address().value, 'https://example.test/admin/unsaved-form')
  await f.remount({ navigation })
  assert.equal(f.address().value, 'https://example.test/admin/unsaved-form')
  assert.equal(f.navigations.length, 1, 'restoring may not navigate or reload an already handled URL')
  assert.equal(f.container.querySelector('.design-browser-start'), null)
  assert.equal(f.container.querySelector('[data-native-active="true"]') !== null, true)
  await f.remount({ navigation: { id: 2, url: 'https://example.test/new-request' } })
  assert.equal(f.address().value, 'https://example.test/new-request')
  assert.equal(f.navigations.length, 2, 'a genuinely new explicit request must still navigate')
})

test('agent-opened normal tabs appear without stealing selection; research pages stay out of the tab strip', async t => {
  const f = await fixture(t)
  await f.render({ navigation: { id: 1, url: 'https://example.test/form' } })
  const tabs = () => f.container.querySelectorAll('[data-browser-tab]').length
  assert.equal(tabs(), 1, 'a single tab keeps the tab strip visible')
  await f.emit({ ...f.scope, tabId: 'agent-background' }, 'https://example.test/search')
  assert.equal(tabs(), 1)
  const normal: BrowserState = { ...f.scope, tabId: 'tab-agent', url: 'https://example.test/article', title: 'Article', loading: false, canGoBack: false, canGoForward: false, userOpened: true }
  f.pages.set(JSON.stringify([f.scope.accountId, f.scope.sessionId, normal.tabId]), normal)
  await f.emit({ ...f.scope, tabId: normal.tabId }, normal.url)
  assert.equal(tabs(), 2)
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, 'main')
  assert.equal(f.address().value, 'https://example.test/form')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-browser-tab="tab-agent"] .design-browser-tab-main')!.click())
  assert.equal(f.address().value, normal.url)
  assert.equal(f.navigations.length, 1, 'selecting the already loaded tab must not reload it')
})

test('restored navigation matching uses the normalized URL, including the implicit trailing slash', async t => {
  const f = await fixture(t)
  const navigation = { id: 1, url: 'https://example.test' }
  await f.render({ navigation })
  assert.equal(f.navigations[0].url, 'https://example.test/')
  await f.emit(f.scope, 'https://example.test/admin/unsaved-form')
  await f.remount({ navigation })
  assert.equal(f.address().value, 'https://example.test/admin/unsaved-form')
  assert.equal(f.navigations.length, 1)
})

test('foreground page links select their already loaded tab once, without replaying navigation', async t => {
  const f = await fixture(t)
  const navigation = { id: 1, url: 'https://example.test/form' }
  await f.render({ navigation })
  const normal: BrowserState = { ...f.scope, tabId: 'tab-link', url: 'https://example.test/article', title: 'Article', loading: false, canGoBack: false, canGoForward: false, userOpened: true }
  f.pages.set(JSON.stringify([f.scope.accountId, f.scope.sessionId, normal.tabId]), normal)
  await f.emit(normal, normal.url, true)
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, normal.tabId)
  assert.equal(f.address().value, normal.url)
  assert.equal(f.navigations.length, 1)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-browser-tab="main"] .design-browser-tab-main')!.click())
  await f.emit(normal, normal.url + '#updated')
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, 'main')
  assert.equal(f.address().value, navigation.url)
  assert.equal(f.navigations.length, 1)
  await f.emit({ ...normal, sessionId: 'other' }, normal.url, true)
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, 'main')
})

test('native closure removes foreground and background tabs without reloading the survivor or reviving closed pages', async t => {
  const f = await fixture(t), navigation = { id: 1, url: 'https://example.test/form' }
  await f.render({ navigation })
  const open = async (id: string, activate: boolean) => {
    const state: BrowserState = { ...f.scope, tabId: id, url: 'https://example.test/' + id, title: id, loading: false, canGoBack: false, canGoForward: false, userOpened: true }
    f.pages.set(JSON.stringify([f.scope.accountId, f.scope.sessionId, id]), state)
    await f.emit(state, state.url, activate)
    return state
  }
  const foreground = await open('foreground', true), background = await open('background', false)
  await f.closed(background)
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, 'foreground')
  assert.equal(f.address().value, foreground.url)
  await f.closed(foreground)
  assert.equal(f.container.querySelectorAll('[data-browser-tab]').length, 1)
  assert.equal(f.address().value, navigation.url)
  assert.equal(f.navigations.length, 1)
  await f.remount({ navigation })
  assert.equal(f.container.querySelectorAll('[data-browser-tab]').length, 1)
  assert.equal(f.address().value, navigation.url)
  const first = await open('first', true), second = await open('second', true)
  await f.closed(first, second)
  assert.equal(f.address().value, navigation.url, 'batched closure cannot select another closed tab')
  await f.closed(f.scope)
  assert.equal(f.address().value, '')
  assert.ok(f.container.querySelector('.design-browser-start'), 'closing the last native page returns to a blank page')
  assert.equal(f.navigations.length, 1)
})

test('late restoration merges new links and closure without losing selection or resurrecting an old page', async t => {
  const f = await fixture(t), navigation = { id: 1, url: 'https://example.test/form' }
  await f.render({ navigation })
  const old: BrowserState = { ...f.scope, tabId: 'old', url: 'https://example.test/old', title: 'Old', loading: false, canGoBack: false, canGoForward: false, userOpened: true }
  f.pages.set(JSON.stringify([f.scope.accountId, f.scope.sessionId, old.tabId]), old)
  await f.emit(old, old.url, true)
  const saved = f.saved(f.scope)
  let finish!: (state: BrowserWorkspaceState) => void
  f.restoreWith(() => new Promise(resolve => { finish = resolve }))
  await f.render({ navigation, active: false })
  await f.render({ navigation, active: true })
  const next: BrowserState = { ...old, tabId: 'new', url: 'https://example.test/new', title: 'New' }
  f.pages.set(JSON.stringify([f.scope.accountId, f.scope.sessionId, next.tabId]), next)
  await f.emit(next, next.url, true)
  await f.closed(old)
  await React.act(async () => finish(saved))
  assert.deepEqual([...f.container.querySelectorAll<HTMLElement>('[data-browser-tab]')].map(tab => tab.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab), ['main', 'new'])
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, 'new')
  assert.equal(f.address().value, next.url)
  assert.equal(f.navigations.length, 1)
})

test('restoration preserves all tabs and the selected tab while a hidden page can keep updating', async t => {
  const f = await fixture(t)
  const navigation = { id: 1, url: 'https://example.test/admin' }
  await f.render({ navigation })
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.newTab"]')!.click())
  const selected = f.container.querySelector<HTMLButtonElement>('[data-browser-tab] [aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab!
  await f.emit({ ...f.scope, tabId: selected }, 'https://example.test/second')
  const count = f.navigations.length
  await f.render({ active: false, navigation })
  await f.emit({ ...f.scope, tabId: selected }, 'https://example.test/second/agent-updated')
  await f.remount({ navigation })
  assert.equal(f.container.querySelectorAll('[data-browser-tab]').length, 2)
  assert.equal(f.container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab, selected)
  assert.equal(f.address().value, 'https://example.test/second/agent-updated')
  assert.equal(f.navigations.length, count)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-browser-tab="main"] .design-browser-tab-main')!.click())
  assert.equal(f.address().value, navigation.url)
  assert.equal(f.navigations.length, count, 'switching restored native tabs must not reload them')
})

test('a late restore response cannot replace a different account or conversation', async t => {
  const f = await fixture(t)
  let finish!: (state: BrowserWorkspaceState) => void
  f.restoreWith(async target => target.sessionId === 's' ? new Promise(resolve => { finish = resolve }) : { tabs: [], activeTabId: 'main' })
  await f.render()
  const other = { accountId: 'other-account', sessionId: 'other-session' }
  await f.render({ scope: other })
  await React.act(async () => finish({ tabs: [{ ...f.scope, tabId: 'main', url: 'https://private.test/admin', title: 'Private', loading: false, canGoBack: false, canGoForward: false }], activeTabId: 'main' }))
  assert.equal(f.address().value, '')
  assert.ok(!f.container.textContent?.includes('Private'))
  assert.ok(f.container.querySelector('[data-site-id="zcool.com.cn"]'), 'a blank restored browser shows the built-in inspiration catalog')
  assert.equal(f.navigations.length, 0)
})

test('failed restoration offers a read-only retry instead of reopening a stale URL', async t => {
  const f = await fixture(t)
  const navigation = { id: 1, url: 'https://example.test/admin' }
  await f.render({ navigation })
  await f.emit(f.scope, 'https://example.test/admin/unsaved-form')
  f.restoreWith(async () => { throw new Error('restore failed') })
  await f.remount({ navigation })
  assert.equal(f.navigations.length, 1)
  assert.match(f.container.textContent ?? '', /workspace.browser.errors.host/)
  f.restoreWith(async target => f.saved(target))
  await React.act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'session.retry')!.click())
  assert.equal(f.address().value, 'https://example.test/admin/unsaved-form')
  assert.equal(f.navigations.length, 1)
})

test('browser tabs support keyboard selection and enforce the new-tab limit', async t => {
  const f = await fixture(t)
  await f.render()
  const add = () => f.container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.newTab"]')!
  await React.act(async () => add().click())
  const tabButtons = () => [...f.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const press = async (key: string) => React.act(async () => {
    f.container.querySelector('[role="tab"][aria-selected="true"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await press('ArrowLeft')
  assert.equal(document.activeElement, tabButtons()[0])
  assert.equal(tabButtons()[0].getAttribute('aria-selected'), 'true')
  await press('End')
  assert.equal(document.activeElement, tabButtons()[1])
  await press('ArrowRight')
  assert.equal(document.activeElement, tabButtons()[0], 'arrow navigation wraps around')
  await press('Home')
  assert.equal(document.activeElement, tabButtons()[0])
  for (let i = 2; i < 16; i++) await React.act(async () => add().click())
  assert.equal(tabButtons().length, 16)
  assert.equal(add().disabled, true)
  const count = f.navigations.length
  await React.act(async () => add().click())
  assert.equal(f.navigations.length, count, 'disabled plus does not create another native page')
})

test('ordinary browser navigation follows the selected tab without overwriting the main page', async t => {
  const f = await fixture(t)
  await f.render({ navigation: { id: 1, url: 'https://example.test/main' } })
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.newTab"]')!.click())
  const tabId = f.container.querySelector('[role="tab"][aria-selected="true"]')!.closest<HTMLElement>('[data-browser-tab]')!.dataset.browserTab!
  await f.render({ navigation: { id: 2, url: 'https://example.test/selected' } })
  assert.deepEqual(f.navigations.at(-1), { tabId, url: 'https://example.test/selected', navigationId: 2 })
  const main = f.saved(f.scope).tabs.find(tab => tab.tabId === 'main')!
  assert.equal(main.url, 'https://example.test/main')
})
