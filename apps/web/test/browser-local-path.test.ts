/**
 * [INPUT]: 真实浏览器地址规范化、BrowserPane 和宿主替身。
 * [OUTPUT]: 验证本机绝对路径转换、特殊字符、地址栏与起始页导航，并保留网络路径和协议限制。
 * [POS]: 本地 HTML 打开回归；不读取用户文件或访问外部网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { browserUrl, type BrowserState, type BrowserTarget } from '@monkeyai/host-bridge'
import { BROWSER_URL_LIMIT } from '@monkeyai/protocol/browser'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('本机绝对路径转换为文件地址，文件名中的特殊字符不变成查询或锚点', () => {
  const cases = [
    ['/tmp/chat-10591c5e/snake.html', 'file:///tmp/chat-10591c5e/snake.html'],
    ['/tmp/中文 page #1?100%.html', 'file:///tmp/%E4%B8%AD%E6%96%87%20page%20%231%3F100%25.html'],
    ['C:\\work\\中文 page #1.html', 'file:///C:/work/%E4%B8%AD%E6%96%87%20page%20%231.html'],
    ['D:/work/snake.html', 'file:///D:/work/snake.html'],
    ['/tmp/literal%2F.html', 'file:///tmp/literal%252F.html'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(browserUrl(input), expected, input)
    assert.equal(browserUrl(expected), expected, '文件地址重复规范化不应再次编码')
  }
  assert.equal(browserUrl(' file:///tmp/page.html?v=1#game '), 'file:///tmp/page.html?v=1#game')
})

test('路径转换仍拒绝网络文件、非法协议、空字节和编码后超长地址', () => {
  for (const input of [
    '//remote.test/share/page.html', '\\\\remote.test\\share\\page.html', '/\\remote.test/page.html',
    '\\work\\page.html', 'file://remote.test/share/page.html', 'file:////remote.test/share/page.html',
    'file:///tmp/a%2fb.html', 'file:///tmp/a%5cb.html', '/tmp/a\0.html', '/tmp/\ud800.html',
    'javascript:alert(1)', 'data:text/html,test', 'ftp://example.test/page.html',
    '/tmp/' + '中'.repeat(Math.floor(BROWSER_URL_LIMIT / 9)),
  ]) assert.throws(() => browserUrl(input), /invalid_browser_url/, input)
})

test('普通网页和本地服务地址的补齐规则保持不变', () => {
  assert.equal(browserUrl(''), 'about:blank')
  assert.equal(browserUrl('example.test/game'), 'https://example.test/game')
  assert.equal(browserUrl('localhost:5180/game'), 'http://localhost:5180/game')
  assert.equal(browserUrl('127.0.0.1:8080/game'), 'http://127.0.0.1:8080/game')
})

test('外部导航、地址栏和起始页均能打开本地路径，且不触发登录导入', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const scope = { accountId: 'a', sessionId: 's' }
  const navigations: string[] = []
  let current: BrowserState | undefined
  let listener: (state: BrowserState) => void = () => {}
  let profileReads = 0
  const browser = {
    restore: async () => ({ tabs: current ? [current] : [], activeTabId: 'main' }),
    navigate: async (target: BrowserTarget, url: string, navigationId?: number) => {
      navigations.push(url)
      current = { ...target, tabId: target.tabId ?? 'main', url, title: '本地网页', loading: true, canGoBack: false, canGoForward: false, ...(navigationId === undefined ? {} : { navigation: { id: navigationId, url } }) }
      return current
    },
    onState: (next: typeof listener) => { listener = next; return () => { listener = () => {} } },
    onFocusAddress: () => () => {},
    chromeProfile: async () => { profileReads++; return { available: true } },
    show: async () => current, hide: async () => {}, capture: async () => '',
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
      DropdownMenuItem: ({ children, onClick, disabled }: { children?: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { type: 'button', onClick, disabled }, children),
    },
    '@monkeyai/host-bridge': { browserUrl },
    '@/services/host': { host: { kind: 'electron', browser } },
    '@/shared/errors': { errorMessage: String },
    './NativeViewport': { NativeViewport: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children) },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  let root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const fillAndSubmit = async (selector: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(selector)!
    assert.ok(input, selector)
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => input.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  }
  const loaded = async () => {
    assert.ok(current)
    current = { ...current, loading: false }
    await React.act(async () => listener(current!))
  }
  const navigation = { id: 1, url: '/tmp/chat-10591c5e/snake.html' }
  const props = { scope, active: true, navigation }
  await React.act(async () => root.render(React.createElement(BrowserPane, props)))
  assert.equal(navigations.at(-1), 'file:///tmp/chat-10591c5e/snake.html')
  assert.equal(container.querySelector('[role="alert"]'), null)
  await loaded()
  await React.act(async () => root.unmount())
  root = createRoot(container)
  await React.act(async () => root.render(React.createElement(BrowserPane, props)))
  assert.equal(navigations.length, 1, '恢复时按规范化地址识别已消费的导航')

  const address = '[aria-label="workspace.browser.address"]'
  await fillAndSubmit(address, 'C:\\work\\中文 page.html')
  assert.equal(navigations.at(-1), 'file:///C:/work/%E4%B8%AD%E6%96%87%20page.html')
  await loaded()
  assert.equal(profileReads, 0, '本地文件没有网站登录状态可导入')
  await fillAndSubmit(address, '//remote.test/share/page.html')
  assert.ok(container.querySelector('[role="alert"]'))
  assert.equal(navigations.length, 2, '网络文件路径不得送入宿主')

  current = undefined
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { ...scope, sessionId: 'start' }, active: true, navigation: null })))
  await fillAndSubmit('.design-browser-start-search input', '/tmp/中文 page.html')
  assert.equal(navigations.at(-1), 'file:///tmp/%E4%B8%AD%E6%96%87%20page.html', '本地路径不能被发送到搜索引擎')
  await loaded()
  assert.equal(profileReads, 0)

  current = undefined
  await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { ...scope, sessionId: 'search' }, active: true, navigation: null })))
  await fillAndSubmit('.design-browser-start-search input', '//remote.test/share/page.html')
  assert.ok(container.querySelector('[role="alert"]'), '起始页非法路径由统一导航入口报告，不抛出事件异常')
  assert.equal(navigations.length, 3)
  await fillAndSubmit(address, 'localhost:5180')
  assert.equal(navigations.at(-1), 'http://localhost:5180/')
})
