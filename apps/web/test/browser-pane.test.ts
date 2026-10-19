import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('design preview refreshes stay on the preview tab while the user edits a new tab address', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const navigations: Array<{ tabId?: string; url: string }> = []
  const actions: string[] = []
  const browser = {
    restore: async () => ({ tabs: [], activeTabId: 'main' }),
    navigate: async (target: { accountId: string; sessionId: string; tabId?: string }, url: string) => {
      navigations.push({ tabId: target.tabId, url })
      return { ...target, tabId: target.tabId ?? 'main', url, title: '', loading: false, canGoBack: false, canGoForward: false }
    },
    onState: () => () => {}, onFocusAddress: () => () => {}, chromeProfile: async () => ({ available: false }),
    action: async (_target: unknown, action: string) => { actions.push(action) }, capture: async () => '', show: async () => {}, hide: async () => {}, close: async () => {}, focusHost: async () => {},
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success: () => {}, error: () => {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/host-bridge': { browserUrl: (input: string) => input === 'about:blank' || /^https?:\/\//.test(input) ? input : `https://${input}` },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    './DesignBrowserChrome': {
      DesignBrowserChrome: ({ url, addressRef, tabs, activeTabId, onUrl, onNewTab, onAction }: { url: string; addressRef: React.Ref<HTMLInputElement>; tabs: { id: string; title: string }[]; activeTabId: string; onUrl(value: string): void; onNewTab(): void; onAction(action: 'reload'): void }) => React.createElement(React.Fragment, null,
        React.createElement('span', { 'data-testid': 'tab-title' }, tabs.find(tab => tab.id === activeTabId)?.title),
        React.createElement('button', { type: 'button', 'data-testid': 'new-tab', onClick: onNewTab }),
        React.createElement('button', { type: 'button', 'data-testid': 'reload', onClick: () => onAction('reload') }),
        React.createElement('input', { ref: addressRef, 'data-testid': 'address', value: url, onChange: (event: React.ChangeEvent<HTMLInputElement>) => onUrl(event.target.value) }),
      ),
      BrowserTabs: ({ tabs, onNewTab }: { tabs: unknown[]; onNewTab(): void }) => React.createElement(React.Fragment, null,
        React.createElement('span', { 'data-testid': 'workspace-tab-count' }, String(tabs.length)),
        React.createElement('button', { type: 'button', 'data-testid': 'workspace-new-tab', onClick: onNewTab }),
      ),
    },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const scope = { accountId: 'a', sessionId: 's' }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, variant: 'design', navigation: { id: 1, url: 'http://preview/one' } })))
  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'http://preview/one' })
  let contentRefreshes = 0
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, variant: 'design', navigation: { id: 2, url: 'http://preview/two' }, content: React.createElement('div', null, 'slide'), contentTitle: '季度汇报', onReloadContent: () => { contentRefreshes++ } })))
  assert.equal(container.querySelector<HTMLElement>('[data-testid="tab-title"]')!.textContent, '季度汇报')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-testid="reload"]')!.click())
  assert.equal(container.querySelector<HTMLInputElement>('[data-testid="address"]')!.value, 'http://preview/two')
  assert.equal(contentRefreshes, 1)
  assert.deepEqual(actions, [], 'DOM preview refresh must not reload the blank native browser tab')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-testid="new-tab"]')!.click())
  assert.equal(container.textContent?.includes('slide'), false, 'a new tab must not retain the main preview content')
  const address = container.querySelector<HTMLInputElement>('[data-testid="address"]')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(address, 'https://example.test')
    address.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, variant: 'design', navigation: { id: 3, url: 'http://preview/three' }, content: React.createElement('div', null, 'slide'), onReloadContent: () => { contentRefreshes++ } })))

  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'http://preview/three' })
  assert.equal(container.querySelector<HTMLInputElement>('[data-testid="address"]')!.value, 'https://example.test')
  address.focus()
  assert.equal(document.activeElement, address)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-testid="reload"]')!.click())
  assert.notEqual(document.activeElement, address, 'browser actions must release address focus so its placeholder can return')
  assert.deepEqual(actions, ['reload'], 'a new tab reload must target its native browser tab')
  assert.equal(contentRefreshes, 1, 'a new tab reload must not refresh the main preview')

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's2' }, active: true, variant: 'design', navigation: null })))
  assert.equal(container.querySelector<HTMLInputElement>('[data-testid="address"]')!.value, '', 'a new conversation must not inherit the previous browser address')
  assert.equal(container.querySelector<HTMLElement>('[data-testid="tab-title"]')!.textContent, '', 'a new conversation starts with its own main tab')
  assert.match(container.textContent ?? '', /广告位招租/, 'a blank design browser shows the shared advertising placeholders')
  assert.equal(container.querySelectorAll('.design-browser-ad-slot').length, 8)
  const startSearch = container.querySelector<HTMLInputElement>('.design-browser-start-search input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(startSearch, '品牌设计')
    startSearch.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => startSearch.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'https://www.baidu.com/s?wd=%E5%93%81%E7%89%8C%E8%AE%BE%E8%AE%A1' })

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's3' }, active: true, navigation: null })))
  assert.match(container.textContent ?? '', /广告位招租/, 'a blank workspace browser uses the shared advertising placeholders')
  assert.equal(container.querySelectorAll('.design-browser-ad-slot').length, 8)
  assert.equal(container.querySelector<HTMLElement>('[data-testid="workspace-tab-count"]')!.textContent, '1')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-testid="workspace-new-tab"]')!.click())
  assert.equal(container.querySelector<HTMLElement>('[data-testid="workspace-tab-count"]')!.textContent, '2')
  assert.match(navigations.at(-1)!.tabId!, /^tab-/)
  assert.equal(navigations.at(-1)!.url, 'about:blank')
})

test('workspace browser offers Chrome cookie import', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const imports: Array<{ accountId: string; sessionId: string; url: string }> = []
  const browser = {
    restore: async () => ({ tabs: [], activeTabId: 'main' }),
    navigate: async (target: { accountId: string; sessionId: string }, url: string) => ({ ...target, url, title: '', loading: false, canGoBack: false, canGoForward: false }),
    onState: () => () => {},
    onFocusAddress: () => () => {},
    chromeProfile: async () => ({ available: true, name: 'Default' }),
    importChromeCookies: async (target: { accountId: string; sessionId: string }, url: string) => { imports.push({ ...target, url }); return { imported: 2, skipped: 0 } },
    action: async () => {},
    capture: async () => '',
    show: async () => {},
    hide: async () => {},
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success: () => {}, error: () => {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/host-bridge': { browserUrl: (input: string) => input },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    './DesignBrowserChrome': {
      DesignBrowserChrome: () => null,
      BrowserTabs: () => null,
      BrowserLoginOffer: ({ canImport, onImport }: { canImport: boolean; onImport(): void }) => React.createElement('button', { type: 'button', disabled: !canImport, 'data-testid': 'cookie-import', onClick: onImport }, '导入'),
    },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  await React.act(async () => root.render(React.createElement(BrowserPane, {
    scope: { accountId: 'a', sessionId: 's' },
    active: true,
    navigation: { id: 1, url: 'https://example.test' },
  })))

  const button = container.querySelector<HTMLButtonElement>('[data-testid="cookie-import"]')
  assert.ok(button, 'workspace browser should show the Chrome import offer')
  assert.equal(button.disabled, false)
  await React.act(async () => button.click())
  assert.deepEqual(imports, [{ accountId: 'a', sessionId: 's', tabId: 'main', url: 'https://example.test' }])
})
