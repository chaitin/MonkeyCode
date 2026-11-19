/**
 * [INPUT]: 依赖真实 BrowserPane、BrowserChrome、React DOM 与可控宿主回执。
 * [OUTPUT]: 验证外部打开使用当前页入口、失败只通知及迟到失败隔离。
 * [POS]: 浏览器外部打开的界面回归；不创建原生视图或实际打开浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { BrowserState, BrowserTarget } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

async function fixture(t: TestContext, pageUrl = 'file:///tmp/space%20page.html', kind = 'electron') {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }
  const loaded = (target: BrowserTarget, url: string): BrowserState => ({ ...target, tabId: target.tabId || 'main', url, title: '预览', loading: false, canGoBack: false, canGoForward: false })
  const requests: Array<{ target?: BrowserTarget; url: string; reject(error: Error): void; resolve(): void }> = []
  const notices: string[] = [], navigations: string[] = []
  let emitState = (_state: BrowserState) => {}
  const request = (url: string, target?: BrowserTarget) => new Promise<void>((resolve, reject) => requests.push({ target, url, resolve, reject }))
  const browser = {
    restore: async (target: BrowserTarget) => ({ tabs: [loaded(target, pageUrl)], activeTabId: 'main' }),
    navigate: async (target: BrowserTarget, url: string) => { navigations.push(url); return loaded(target, url) },
    openExternal: (target: BrowserTarget, url: string) => request(url, target),
    onState: (run: typeof emitState) => { emitState = run; return () => { emitState = () => {} } },
    onFocusAddress: () => () => {}, chromeProfile: async () => ({ available: false }),
    action: async () => {}, capture: async () => '', show: async () => {}, hide: async () => {}, close: async () => {}, focusHost() {},
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success() {}, error: (message: string) => notices.push(message) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuTrigger: ({ render, children }: { render?: React.ReactElement; children?: React.ReactNode }) => render ? React.cloneElement(render, {}, children) : null,
      DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuItem: ({ children, onClick, disabled }: { children?: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { type: 'button', disabled, onClick }, children),
    },
    '@monkeyai/host-bridge': { browserUrl: (url: string) => url },
    '@/services/host': { host: { kind, browser, openExternal: (url: string) => request(url) } },
    '@/shared/errors': { errorMessage: String },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', { 'data-native-viewport': true }, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let props = { scope, active: true, navigation: null }
  let mounted = true
  const render = async (next = {}) => {
    props = { ...props, ...next }
    await React.act(async () => root.render(React.createElement(BrowserPane, props)))
  }
  const unmount = async () => { if (mounted) { mounted = false; await React.act(async () => root.unmount()) } }
  t.after(async () => { await unmount(); dom.close() })
  const external = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'workspace.browser.external')!
  await render()
  if (kind !== 'electron') await React.act(async () => emitState(loaded(scope, pageUrl)))
  return { container, scope, requests, notices, navigations, render, unmount,
    click: async () => { await React.act(async () => external().click()) },
    fail: async (index = 0) => { await React.act(async () => requests[index].reject(new Error('打开失败'))) },
    state: async (url: string) => { await React.act(async () => emitState(loaded(scope, url))) },
  }
}

test('本地 HTML 使用当前标签的专用入口，失败只通知且保留内置页面', async t => {
  const f = await fixture(t)
  const navigationsBefore = [...f.navigations]
  await f.click()
  assert.deepEqual(f.requests.map(({ target, url }) => ({ target, url })), [{ target: { ...f.scope, tabId: 'main' }, url: 'file:///tmp/space%20page.html' }])
  await f.fail()
  assert.deepEqual(f.notices, ['workspace.browser.errors.external'])
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(f.container.querySelector<HTMLInputElement>('.design-browser-address')!.value, 'file:///tmp/space%20page.html')
  assert.deepEqual(f.navigations, navigationsBefore)
  assert.ok(f.container.querySelector('[data-native-viewport]'))
})

test('普通网址仍使用当前页打开，成功不弹错误', async t => {
  const f = await fixture(t, 'https://example.test/')
  await f.click()
  await React.act(async () => f.requests[0].resolve())
  assert.equal(f.requests[0].url, 'https://example.test/')
  assert.deepEqual(f.notices, [])
})

for (const change of ['account', 'session', 'tab', 'url', 'hidden', 'unmount']) {
  test('忽略切换后的迟到打开失败：' + change, async t => {
    const f = await fixture(t)
    await f.click()
    if (change === 'account') await f.render({ scope: { accountId: 'b', sessionId: 's' } })
    if (change === 'session') await f.render({ scope: { accountId: 'a', sessionId: 'other' } })
    if (change === 'tab') await React.act(async () => f.container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.newTab"]')!.click())
    if (change === 'url') await f.state('https://example.test/other')
    if (change === 'hidden') await f.render({ active: false })
    if (change === 'unmount') await f.unmount()
    await f.fail()
    assert.deepEqual(f.notices, [])
    assert.equal(f.container.querySelector('[role="alert"]'), null)
  })
}

test('重复操作只提示最新请求的错误', async t => {
  const f = await fixture(t, 'https://example.test/')
  await f.click(); await f.click()
  assert.deepEqual(f.requests[0].target, { ...f.scope, tabId: 'main' })
  await f.fail(0)
  assert.deepEqual(f.notices, [])
  await f.fail(1)
  assert.deepEqual(f.notices, ['workspace.browser.errors.external'])
})
