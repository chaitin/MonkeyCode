/**
 * [INPUT]: 依赖真实 BrowserPane、浏览器工具栏与宿主替身。
 * [OUTPUT]: 验证两处输入框的搜索与网址导航、标签关闭、预览刷新、登录导入和灵感目录，不创建原生视图。
 * [POS]: workspace 浏览器行为回归；共用工具页头不改变标签操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { browserUrl, type BrowserState } from '@monkeyai/host-bridge'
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
    onState: () => () => {}, onFocusAddress: () => () => {}, chromeProfile: async () => ({ profiles: [] }),
    action: async (_target: unknown, action: string) => { actions.push(action) }, capture: async () => '', show: async () => {}, hide: async () => {}, close: async () => {}, focusHost: async () => {},
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success: () => {}, error: () => {} } },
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
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const scope = { accountId: 'a', sessionId: 's' }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, navigationTarget: 'main', navigation: { id: 1, url: 'http://preview/one' } })))
  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'http://preview/one' })
  let contentRefreshes = 0
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, navigationTarget: 'main', navigation: { id: 2, url: 'http://preview/two' }, content: React.createElement('div', null, 'slide'), contentTitle: '季度汇报', onReloadContent: () => { contentRefreshes++ } })))
  assert.equal(container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"] span')!.textContent, '季度汇报')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.reload"]')!.click())
  assert.equal(container.querySelector<HTMLInputElement>('.design-browser-address')!.value, 'http://preview/two')
  assert.equal(contentRefreshes, 1)
  assert.deepEqual(actions, [], 'DOM preview refresh must not reload the blank native browser tab')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.newTab"]')!.click())
  assert.equal(container.textContent?.includes('slide'), false, 'a new tab must not retain the main preview content')
  const address = container.querySelector<HTMLInputElement>('.design-browser-address')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(address, 'https://example.test')
    address.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope, active: true, navigationTarget: 'main', navigation: { id: 3, url: 'http://preview/three' }, content: React.createElement('div', null, 'slide'), onReloadContent: () => { contentRefreshes++ } })))

  assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'http://preview/three' })
  assert.equal(container.querySelector<HTMLInputElement>('.design-browser-address')!.value, 'https://example.test')
  address.focus()
  assert.equal(document.activeElement, address)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.reload"]')!.click())
  assert.notEqual(document.activeElement, address, 'browser actions must release address focus so its placeholder can return')
  assert.deepEqual(actions, ['reload'], 'a new tab reload must target its native browser tab')
  assert.equal(contentRefreshes, 1, 'a new tab reload must not refresh the main preview')

  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's2' }, active: true, navigationTarget: 'main', navigation: null })))
  assert.equal(container.querySelector<HTMLInputElement>('.design-browser-address')!.value, '', 'a new conversation must not inherit the previous browser address')
  assert.equal(container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"] span')!.textContent, 'workspace.browser.emptyTab', 'a new conversation starts with its own main tab')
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
  const submitText = async (selector: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(selector)!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => input.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  }
  for (const [selector, query] of [
    ['.design-browser-start-search input', '海报 字体'],
    ['.design-browser-address', '海报 配色'],
    ['.design-browser-address', '品牌设计'],
    ['.design-browser-address', 'C++ & 配色'],
  ]) {
    await submitText(selector, query)
    assert.deepEqual(navigations.at(-1), { tabId: 'main', url: 'https://www.baidu.com/s?wd=' + encodeURIComponent(query) })
  }
  await submitText('.design-browser-address', 'example.test?view=1#top')
  assert.equal(navigations.at(-1)?.url, 'https://example.test/?view=1#top')
  const beforeBlank = navigations.length
  await submitText('.design-browser-address', '   ')
  assert.equal(navigations.length, beforeBlank)
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'a', sessionId: 's2b' }, active: true, navigationTarget: 'main', navigation: null })))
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
  assert.equal(container.querySelectorAll('[role="tab"]').length, 1)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.newTab"]')!.click())
  assert.equal(container.querySelectorAll('[role="tab"]').length, 2)
  assert.match(navigations.at(-1)!.tabId!, /^tab-/)
  assert.equal(navigations.at(-1)!.url, 'about:blank')
})

test('workspace browser offers Chrome cookie import only after a newly entered address loads', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const imports: Array<{ accountId: string; sessionId: string; url: string; profileId: string; documentId: string }> = []
  let reloads = 0, tabInstanceId = 'first-instance'
  let emitState: (state: { accountId: string; sessionId: string; tabId?: string; url: string; loading: boolean; error?: string }) => void = () => {}
  const browser = {
    restore: async () => ({ tabs: [], activeTabId: 'main' }),
    navigate: async (target: { accountId: string; sessionId: string; tabId?: string }, url: string) => ({ ...target, tabId: target.tabId ?? 'main', url, title: '', loading: true, canGoBack: false, canGoForward: false }),
    onState: (cb: typeof emitState) => { emitState = cb; return () => { if (emitState === cb) emitState = () => {} } },
    onFocusAddress: () => () => {},
    chromeProfile: async () => ({ profiles: [{ id: 'personal', name: '个人' }, { id: 'work', name: '工作' }] }),
    importChromeCookies: async (target: { accountId: string; sessionId: string }, url: string, profileId: string, documentId: string): Promise<import('@monkeyai/host-bridge').ChromeImportResult> => { imports.push({ ...target, url, profileId, documentId }); return { imported: 2, skipped: 0 } },
    action: async () => { throw Error('回执不能走普通标签刷新') },
    reloadDocument: async (_target: object, url: string, documentId: string) => { assert.equal(url, 'https://other.test'); assert.equal(documentId, 'reloaded'); reloads++; return true },
    capture: async () => '',
    show: async () => {},
    hide: async () => {},
  }
  const loaded = (url: string, scope = { accountId: 'a', sessionId: 's' }, documentId = 'loaded') => ({ ...scope, tabId: 'main', tabInstanceId, url, documentId, title: '', loading: false, canGoBack: false, canGoForward: false })
  const fillAddress = async (value: string) => {
    const address = container.querySelector<HTMLInputElement>('input[aria-label="workspace.browser.address"]')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(address, value)
      address.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    return address
  }
  const loader = createSourceLoader({
    '@/shared/ui/SelectField': { SelectField: ({ value, options, onChange }: {value: string; options: {value: string; label: string}[]; onChange(value: string): void}) => React.createElement('select', {value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}, React.createElement('option', {value: ''}), options.map(o => React.createElement('option', {key: o.value, value: o.value}, o.label))) },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success: () => {}, error: () => {} } },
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
    '@monkeyai/host-bridge': { browserUrl: (input: string) => input },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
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
  await React.act(async () => emitState(loaded('https://example.test')))
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'opening or restoring a page must not show the cookie import offer')

  await React.act(async () => root.render(React.createElement(BrowserPane, {
    scope: { accountId: 'a', sessionId: 'blank' },
    active: true,
    navigation: null,
  })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-site-id="zcool.com.cn"]')!.click())
  await React.act(async () => emitState(loaded('https://www.zcool.com.cn/', { accountId: 'a', sessionId: 'blank' })))
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'clicking an inspiration site is not entering an address')

  const sameAddress = await fillAddress('https://www.zcool.com.cn/')
  await React.act(async () => sameAddress.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  await React.act(async () => emitState(loaded('https://www.zcool.com.cn/', { accountId: 'a', sessionId: 'blank' })))
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'submitting the current address must not show the cookie import offer')

  const address = await fillAddress('https://login.test')
  await React.act(async () => address.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'the offer waits until the newly entered page finishes loading')
  await React.act(async () => emitState(loaded('https://login.test', { accountId: 'a', sessionId: 'blank' })))

  const button = container.querySelector<HTMLButtonElement>('.design-browser-login-import')
  assert.ok(button, 'a newly entered address should show the Chrome import offer after the page loads')
  assert.equal(button.disabled, false)
  assert.ok(container.querySelector('button[aria-label="workspace.browser.more"]'), 'the address bar ends with a more menu')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.design-browser-login button[aria-label="common.close"]')!.click())
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'closing the offer hides it')

  const again = await fillAddress('https://other.test')
  await React.act(async () => again.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  await React.act(async () => emitState(loaded('https://other.test', { accountId: 'a', sessionId: 'blank' })))
  assert.equal(container.querySelector('.design-browser-login-import'), null, 'closing the offer must keep it from appearing on the next address')
  const importItem = [...container.querySelectorAll('button')].find(item => item.textContent === 'workspace.browser.importCookies')
  assert.ok(importItem, 'the more menu keeps a manual cookie import')
  assert.equal(importItem.disabled, false)
  await React.act(async () => importItem.click())
  const chooser = () => document.querySelector('.browser-import-dialog')
  const dialogButton = (label: string) => [...chooser()!.querySelectorAll('button')].find(button => button.textContent === label)!
  const selectWork = async () => {
    const select = chooser()!.querySelector('select')!
    assert.equal(select.value, '')
    assert.equal(dialogButton('workspace.browser.cookieImport.confirm').disabled, true)
    await React.act(async () => { select.value = 'work'; select.dispatchEvent(new window.Event('change', { bubbles: true })) })
    await React.act(async () => dialogButton('workspace.browser.cookieImport.confirm').click())
  }
  const cancel = dialogButton('common.cancel')
  await React.act(async () => cancel.click())
  assert.equal(chooser(), null)
  assert.equal(imports.length, 0, '取消不读取 Cookie')
  await React.act(async () => importItem.click())
  await React.act(async () => emitState(loaded('https://other.test', { accountId: 'a', sessionId: 'blank' }, 'reloaded')))
  assert.equal(chooser(), null, '同址重载使旧选择失效，需要重新确认')
  await React.act(async () => importItem.click())
  assert.equal(imports.length, 0, '列出来源不是导入授权')
  await selectWork()
  assert.deepEqual(imports, [{ accountId: 'a', sessionId: 'blank', tabId: 'main', url: 'https://other.test', profileId: 'work', documentId: 'reloaded' }])
  const notice = () => container.querySelector('[role="status"]')?.textContent
  assert.equal(notice(), 'workspace.browser.cookieImport.imported')
  assert.equal(reloads, 0)
  const clickRefresh = () => React.act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === 'workspace.browser.cookieImport.refresh')!.click())
  const reloadOriginal = browser.reloadDocument
  browser.reloadDocument = async () => false
  await clickRefresh()
  assert.equal(notice(), 'workspace.browser.cookieImport.imported', '宿主拒绝刷新不会删除回执')
  assert.ok(container.textContent?.includes('workspace.browser.cookieImport.refreshUnavailable'))
  assert.equal(container.querySelector('[role="alert"]'), null)
  browser.reloadDocument = reloadOriginal
  await clickRefresh()
  assert.equal(reloads, 1)
  for (const [result, expected] of [[{ imported: 0, skipped: 0, issue: 'busy' }, 'busy'], [{ imported: 0, skipped: 0, profileUnavailable: true }, 'profileGone'], [{ imported: 1, skipped: 1 }, 'partial'], [{ imported: 0, skipped: 0 }, 'unavailable'], [{ imported: 0, skipped: 2 }, 'failed'], [null, 'failed']] as const) {
    browser.importChromeCookies = async () => { if (!result) throw new Error('模拟导入失败'); return result }
    await React.act(async () => importItem.click())
    await selectWork()
    assert.equal(notice(), 'workspace.browser.cookieImport.' + expected)
    assert.equal(container.querySelector('[role="alert"]'), null)
    assert.equal(again.value, 'https://other.test')
    assert.equal(importItem.disabled, false)
  }
  let rejectImport!: () => void
  browser.importChromeCookies = () => new Promise((_resolve, reject) => { rejectImport = () => reject(new Error('迟到的导入结果')) })
  await React.act(async () => importItem.click())
  await selectWork()
  await React.act(async () => emitState(loaded('https://next.test', { accountId: 'a', sessionId: 'blank' })))
  await React.act(async () => rejectImport())
  assert.equal(notice(), undefined)
  assert.equal(container.querySelector('[role="alert"]'), null)
  assert.equal(importItem.disabled, false)
  // 迟到的中断回执不能盖住新站点；回到原标签原站点时仍能核对账号。
  let finishImport!: (result: import('@monkeyai/host-bridge').ChromeImportResult) => void
  browser.importChromeCookies = () => new Promise(resolve => { finishImport = resolve })
  await React.act(async () => importItem.click())
  await selectWork()
  const navigateMock = (url: string) => React.act(async () => emitState(loaded(url, { accountId: 'a', sessionId: 'blank' })))
  await navigateMock('https://unrelated.test')
  await React.act(async () => finishImport({ imported: 1, skipped: 1, issue: 'interruptedAfterWrite' }))
  assert.equal(notice(), undefined)
  await navigateMock('https://next.test/account')
  assert.equal(notice(), 'workspace.browser.cookieImport.interrupted')
  const bar = container.querySelector('[role="status"]')!.parentElement!
  assert.ok(![...bar.querySelectorAll('button')].some(button => button.textContent === 'session.retry'))
  assert.equal(reloads, 1, '中断不自动刷新或重试')
  await React.act(async () => [...bar.querySelectorAll('button')].find(b => b.textContent === 'common.close')!.click())
  await navigateMock('https://unrelated.test')
  await navigateMock('https://next.test')
  assert.equal(notice(), undefined)
  await React.act(async () => importItem.click())
  await selectWork()
  await navigateMock('https://unrelated.test')
  await navigateMock('https://next.test')
  browser.importChromeCookies = async () => ({ imported: 0, skipped: 0, issue: 'busy' })
  await React.act(async () => importItem.click())
  await selectWork()
  assert.equal(notice(), 'workspace.browser.cookieImport.busy')
  await React.act(async () => finishImport({ imported: 1, skipped: 0, issue: 'interruptedAfterWrite' }))
  assert.equal(notice(), 'workspace.browser.cookieImport.interrupted', '占用提示不能遮住随后到达的写入回执')
  assert.equal(reloads, 1)
  // 手动刷新返回得晚：不能删掉新的导入回执。
  let finishRefresh!: (ok: boolean) => void
  browser.reloadDocument = () => new Promise(resolve => { finishRefresh = resolve })
  await clickRefresh()
  browser.importChromeCookies = async () => ({ imported: 2, skipped: 0 })
  await React.act(async () => importItem.click())
  await selectWork()
  await React.act(async () => finishRefresh(true))
  assert.equal(notice(), 'workspace.browser.cookieImport.imported')
  // 旧回执已存在，还有一笔结果未返回。关闭后重用 main 和同一地址也不能继承任一笔。
  browser.importChromeCookies = () => new Promise(resolve => { finishImport = resolve })
  await React.act(async () => importItem.click())
  await selectWork()
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.closeTab"]')!.click())
  tabInstanceId = 'second-instance'
  await navigateMock('https://next.test')
  assert.equal(notice(), undefined, '旧回执不能显示在重开的标签')
  await React.act(async () => finishImport({ imported: 1, skipped: 0, issue: 'interruptedAfterWrite' }))
  assert.equal(notice(), undefined, '关闭后迟到的回执也不能显示在重开的标签')
  const reopenedImport = [...container.querySelectorAll('button')].find(item => item.textContent === 'workspace.browser.importCookies')!
  browser.chromeProfile = async () => ({ profiles: [] })
  await React.act(async () => reopenedImport.click())
  assert.equal(notice(), 'workspace.browser.cookieImport.noProfiles')
  browser.chromeProfile = async () => { throw new Error('配置不可读') }
  await React.act(async () => reopenedImport.click())
  assert.equal(notice(), 'workspace.browser.cookieImport.profilesFailed')
})

test('the only browser tab can be closed back to the start page', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const navigations: string[] = []
  const closed: string[] = []
  let emitState: (state: BrowserState) => void = () => {}
  const browser = {
    restore: async () => ({ tabs: [], activeTabId: 'main' }),
    navigate: async (target: { tabId?: string }, url: string) => { navigations.push(url); return { ...target, tabId: target.tabId ?? 'main', url, title: url === 'about:blank' ? '' : '含情社区', loading: false, canGoBack: false, canGoForward: false } },
    onState: (listener: typeof emitState) => { emitState = listener; return () => { emitState = () => {} } },
    onFocusAddress: () => () => {},
    chromeProfile: async () => ({ profiles: [] }),
    action: async () => {},
    capture: async () => '',
    show: async () => {},
    hide: async () => {},
    close: async (target: { accountId: string; sessionId: string; tabId?: string }) => {
      closed.push(target.tabId ?? 'main')
      emitState({ ...target, tabId: target.tabId ?? 'main', url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false, closed: true })
    },
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { success: () => {}, error: () => {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuTrigger: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuItem: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
    },
    '@monkeyai/host-bridge': { browserUrl: (input: string) => input },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const { BrowserTabs } = loader.load(loader.source('features/workspace/BrowserChrome.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const tabs = document.createElement('div')
  document.body.append(tabs)
  const tabsRoot = createRoot(tabs)
  t.after(async () => {
    await React.act(async () => { tabsRoot.unmount(); root.unmount() })
    dom.close()
  })
  await React.act(async () => tabsRoot.render(React.createElement(BrowserTabs, {
    tabs: [{ id: 'main', title: '含情社区' }], activeTabId: 'main', activeTitle: '含情社区',
    onNewTab() {}, onSelectTab() {}, onCloseTab() {},
  })))
  assert.equal(tabs.querySelectorAll('button[aria-label="workspace.browser.closeTab"]').length, 1, 'a single tab still has a close button')

  await React.act(async () => root.render(React.createElement(BrowserPane, {
    scope: { accountId: 'a', sessionId: 's' }, active: true, navigationTarget: 'main', navigation: { id: 1, url: 'https://hanqing.example/topic' },
  })))
  const chrome = container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.closeTab"]')
  assert.ok(chrome, 'the open page shows a close button on its only tab')
  await React.act(async () => chrome.click())
  assert.deepEqual(closed, ['main'])
  assert.equal(navigations.at(-1), 'about:blank')
  assert.ok(container.querySelector('.design-browser-start'), 'closing the only tab returns to the start page')
  assert.equal(container.querySelector<HTMLInputElement>('.design-browser-address')?.value, '')

  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.newTab"]')!.click())
  assert.equal(container.querySelectorAll('button[aria-label="workspace.browser.closeTab"]').length, 2)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.closeTab"]')!.click())
  assert.equal(container.querySelectorAll('button[aria-label="workspace.browser.closeTab"]').length, 1)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="workspace.browser.closeTab"]')!.click())
  assert.equal(closed.length, 3)
  assert.match(closed.at(-1)!, /^tab-/)
  assert.equal(container.querySelectorAll('button[aria-label="workspace.browser.closeTab"]').length, 1, 'closing the last non-main tab must leave only a blank main tab')
  assert.ok(container.querySelector('.design-browser-start'))
  assert.equal(container.querySelector<HTMLInputElement>('.design-browser-address')?.value, '')
})
