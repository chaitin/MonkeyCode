import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('the built-in inspiration catalog keeps all 79 sites', async () => {
  const loader = createSourceLoader({})
  const catalog = loader.load(loader.source('features/workspace/browser-inspiration.ts'))
  const sites = catalog.BROWSER_INSPIRATION_SITES as Array<{ id: string; title: string; url: string; region: string; category: string }>
  assert.equal(sites.length, 79)
  assert.equal(new Set(sites.map(site => `${site.region}:${site.id}`)).size, 79)
  assert.equal(sites.filter(site => site.region === 'domestic').length, 39)
  assert.equal(sites.filter(site => site.region === 'overseas').length, 40)
  assert.deepEqual([...new Set(sites.map(site => site.category))], ['filmMotion', 'visualDesign', 'brandCreative', 'architectureProduct'])
  for (const site of sites) {
    assert.ok(site.title.trim(), site.id)
    const url = new URL(site.url)
    assert.ok(url.protocol === 'https:' || url.protocol === 'http:', site.id)
    assert.equal(url.username, '', site.id)
    assert.equal(url.password, '', site.id)
  }
  assert.equal(catalog.inspirationRegion('zh-CN'), 'domestic')
  assert.equal(catalog.inspirationRegion('en'), 'overseas')
  for (const id of ['film-grab.com', 'shot.cafe', 'thedieline.com', 'stashmedia.tv']) assert.equal(catalog.inspirationLogo(id), `/browser-sites/inspiration/${id}.png`)
  assert.equal(catalog.inspirationLogoBackground('savee.it'), 'dark')
  assert.equal(catalog.inspirationLogoBackground('design360.cn'), 'dark')
  assert.equal(catalog.inspirationLogoBackground('stashmedia.tv'), 'dark')
  assert.equal(catalog.inspirationLogoBackground('mubi.com'), 'light')
  const publicRoot = fileURLToPath(new URL('../public', import.meta.url))
  for (const site of sites) {
    const logo = catalog.inspirationLogo(site.id) as string
    assert.equal(logo.startsWith('/browser-sites/inspiration/'), true, site.id)
    assert.equal(existsSync(`${publicRoot}${logo}`), true, site.id)
  }
  const domesticFilm = catalog.inspirationSites('domestic', 'filmMotion')
  assert.deepEqual(catalog.inspirationWindow(domesticFilm, 0).map((site: { id: string }) => site.id), domesticFilm.slice(0, 5).map((site: { id: string }) => site.id))
  assert.deepEqual(catalog.inspirationWindow(domesticFilm, 5).map((site: { id: string }) => site.id), domesticFilm.slice(5, 10).map((site: { id: string }) => site.id))
  assert.equal(catalog.inspirationWindow(domesticFilm, 10).length, 5)
})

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
  assert.equal(container.querySelectorAll('.design-browser-site').length, 20, 'each of the four categories shows five sites')
  assert.equal(container.querySelector('[data-site-id="xinpianchang.com"] img')?.getAttribute('src'), '/browser-sites/inspiration/xinpianchang.com.ico')
  assert.equal(container.querySelector('[data-site-id="site.frameset.app"]'), null, 'the sixth film site stays out of the first window')
  assert.equal(container.querySelector('[data-site-id="zcool.com.cn"] .design-browser-site-title')?.textContent, '站酷')
  assert.equal(container.querySelector('.design-browser-inspiration h2')?.textContent, 'workspace.browser.inspiration.title')
  assert.equal(container.textContent?.includes('workspace.browser.inspiration.subtitle'), false, 'the directory does not repeat the shuffle instructions')
  assert.equal(container.querySelector('.design-browser-site strong'), null, 'site names are ordinary navigation labels, not emphasized headings')
  const siteLogo = container.querySelector<HTMLImageElement>('[data-site-id="zcool.com.cn"] img')!
  assert.equal(siteLogo.width, 16)
  assert.equal(siteLogo.height, 16)
  assert.equal(siteLogo.dataset.logoBackground, 'light')
  await React.act(async () => siteLogo.dispatchEvent(new window.Event('error')))
  assert.equal(container.querySelector('[data-site-id="zcool.com.cn"] .design-browser-site-mark')?.textContent, '站')
  assert.equal(container.querySelector('[data-region="domestic"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(container.querySelector('[data-region="domestic"] span')?.textContent, '39')
  const startSearch = container.querySelector<HTMLInputElement>('.design-browser-start-search input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(startSearch, '品牌设计')
    startSearch.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => startSearch.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'https://www.baidu.com/s?wd=%E5%93%81%E7%89%8C%E8%AE%BE%E8%AE%A1' })
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's2b' }, active: true, variant: 'design', navigation: null })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-site-id="zcool.com.cn"]')!.click())
  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'https://www.zcool.com.cn/' })

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's3' }, active: true, navigation: null })))
  assert.equal(container.querySelectorAll('.design-browser-site').length, 20, 'a blank workspace browser uses the same five-site windows')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-inspiration-shuffle]')!.click())
  assert.equal(container.querySelector('[data-site-id="xinpianchang.com"]'), null)
  assert.ok(container.querySelector('[data-site-id="campaign.nowness.cn"]'), 'shuffle advances each category by five sites')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-region="overseas"]')!.click())
  assert.equal(container.querySelectorAll('.design-browser-site').length, 20, 'switching region starts a fresh five-site window')
  assert.equal(container.querySelector('[data-site-id="zcool.com.cn"]'), null)
  assert.equal(container.querySelector('[data-site-id="behance.net"] img')?.getAttribute('src'), '/browser-sites/inspiration/behance.net.png')
  assert.equal(container.querySelector('[data-region="overseas"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(container.querySelector('[data-region="overseas"] span')?.textContent, '40')
  assert.equal(container.querySelector('[data-site-id="film-grab.com"] img')?.getAttribute('src'), '/browser-sites/inspiration/film-grab.com.png')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-inspiration-shuffle]')!.click())
  assert.equal(container.querySelector('[data-site-id="savee.it"] img')?.getAttribute('data-logo-background'), 'dark')
  // 右栏里只有一个标签页时没有标签行，新建标签在地址栏这一行；有了第二个标签，标签行才出现
  assert.equal(container.querySelector('[data-testid="workspace-tab-count"]'), null)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.newTab"]')!.click())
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
