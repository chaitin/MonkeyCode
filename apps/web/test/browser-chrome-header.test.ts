/**
 * [INPUT]: 真实 BrowserChrome、WorkbenchHeader、界面偏好与可控宿主。
 * [OUTPUT]: 验证同位切换不重建正文、焦点和标签键盘操作、收起时新建及上限、导航专用模式、状态恢复和宿主布尔白名单。
 * [POS]: 浏览器页头的独立回归，不修改既有测试或用户偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

type ChromeProps = React.ComponentProps<typeof import('../src/features/workspace/BrowserChrome').BrowserChrome>

async function fixture(t: TestContext, saved: Record<string, unknown> = {}, mirror = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const writes: Record<string, unknown>[] = [], events: string[] = []
  const listeners: ((value: Record<string, unknown>) => void)[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@/services/host': { host: {
      getPrefs: async () => ({ ...saved }),
      setPrefs: async (patch: Record<string, unknown>) => { Object.assign(saved, patch); writes.push({ ...patch }) },
      onPrefsChanged: (listener: typeof listeners[number]) => { listeners.push(listener); return () => {} },
    } },
    '@monkeyai/ui/components/button': { Button: React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(({ children, ...props }, ref) => React.createElement('button', { ...props, ref }, children)) },
    '@monkeyai/ui/components/input': { Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => React.createElement('input', { ...props, ref })) },
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children),
      DropdownMenuTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) => React.cloneElement(render, {}, children),
      DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => React.createElement('div', { role: 'menu' }, children),
      DropdownMenuItem: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', { ...props, type: 'button', role: 'menuitem' }, children),
    },
  })
  const { BrowserChrome } = loader.load(loader.source('features/workspace/BrowserChrome.tsx'))
  const { WorkbenchHeader } = loader.load(loader.source('features/workspace/WorkbenchHeader.tsx'))
  const { usePrefs } = loader.load(loader.source('shared/prefs/store.ts'))
  await usePrefs.getState().hydrate()
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  let props: ChromeProps = {
    state: { accountId: 'a', sessionId: 's', url: 'https://example.test/', title: '页面一', loading: false, canGoBack: true, canGoForward: false },
    url: 'https://example.test/', addressRef: React.createRef<HTMLInputElement>(),
    tabs: [{ id: 'one', title: '页面一' }, { id: 'two', title: '页面二' }], activeTabId: 'one',
    onUrl() {}, onNavigate() { events.push('navigate') }, onAction(action) { events.push(action) },
    onNewTab() { events.push('new') }, onSelectTab(id) { events.push('select:' + id); props = { ...props, activeTabId: id }; draw() },
    onCloseTab(id) { events.push('close:' + id) }, onCapture() {}, onOpenExternal() {}, onCopy() {}, bookmarked: false,
  }
  const pane = (key: string, chromeProps: ChromeProps) => React.createElement('section', { key, 'data-pane': key },
    React.createElement(WorkbenchHeader, {
      navigation: React.createElement('nav', null, React.createElement('button', null, '工具导航')),
      actions: React.createElement('button', { 'data-panel-close': true }, '关闭面板'),
    }, React.createElement('div', { className: 'workbench-pane-content' }, React.createElement(BrowserChrome, chromeProps), React.createElement('textarea', { 'data-draft': true, defaultValue: '草稿' }))))
  const draw = () => root.render(React.createElement(React.Fragment, null,
    pane('first', props), mirror && pane('second', { ...props, tabs: [{ id: 'other', title: '另一面板' }], activeTabId: 'other' })))
  const render = async (patch: Partial<ChromeProps> = {}) => { props = { ...props, ...patch }; await React.act(async () => draw()) }
  await render()
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const first = container.querySelector<HTMLElement>('[data-pane="first"]')!
  return { container, first, saved, writes, events, listeners, usePrefs, render,
    toggle: () => first.querySelector<HTMLButtonElement>('.browser-tabs-toggle')!,
    click: async (button: HTMLButtonElement) => { await React.act(async () => button.click()) },
    region: () => first.querySelector<HTMLElement>('.browser-tabs-region')!,
    tools: () => first.querySelector<HTMLElement>('.workbench-pane-navigation')!,
    newItem: () => first.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="workspace.browser.newTab"]')!,
  }
}

test('默认显示工具导航，标签切换只占同一个页头且不重建正文', async t => {
  const f = await fixture(t)
  const content = f.first.querySelector('.workbench-pane-content')
  const draft = f.first.querySelector<HTMLTextAreaElement>('[data-draft]')!
  draft.value = '尚未保存的内容'
  assert.equal(f.tools().hidden, false)
  assert.equal(f.region().hidden, true)
  assert.equal(f.first.querySelectorAll('.workbench-pane-header .design-browser-tab-close').length, 0)
  assert.equal(f.toggle().getAttribute('aria-expanded'), 'false')
  assert.equal(f.toggle().getAttribute('aria-controls'), f.region().id)
  await f.click(f.toggle())
  assert.equal(f.tools().hidden, true)
  assert.equal(f.region().hidden, false)
  assert.ok(f.first.querySelector('.workbench-header-slot')!.contains(f.region()))
  assert.equal(f.first.querySelector('.design-browser-chrome > .browser-tabs-region'), null)
  assert.equal(f.first.querySelectorAll('.workbench-pane-header').length, 1)
  assert.ok(f.first.querySelector('.workbench-pane-header [data-panel-close]'))
  assert.equal(f.first.querySelector('.workbench-pane-content'), content)
  assert.equal(f.first.querySelector('[data-draft]'), draft)
  assert.equal(draft.value, '尚未保存的内容')
  await f.click(f.first.querySelector<HTMLButtonElement>('.browser-tabs-back')!)
  assert.equal(f.tools().hidden, false)
  assert.equal(f.region().hidden, true)
  assert.equal(document.activeElement, f.toggle())
  assert.deepEqual(f.writes, [{ browserTabsExpanded: true }, { browserTabsExpanded: false }])
})

test('标签数量和当前网页变化不会自动切换工具导航与标签页头', async t => {
  const f = await fixture(t)
  await f.render({ tabs: [{ id: 'one', title: '页面一' }], activeTabId: 'one' })
  assert.equal(f.region().hidden, true)
  assert.equal(f.toggle().textContent, '')
  assert.match(f.toggle().getAttribute('aria-label')!, /count=1/)
  await f.click(f.toggle())
  await f.render({ tabs: [{ id: 'one', title: '新标题' }, { id: 'new', title: '新网页' }], activeTabId: 'new' })
  assert.equal(f.region().hidden, false)
  assert.equal(f.toggle().textContent, '')
  assert.match(f.toggle().getAttribute('aria-label')!, /count=2/)
  assert.deepEqual(f.writes, [{ browserTabsExpanded: true }])
})

test('收起时更多菜单可新建且不依赖当前页，上限仍阻止新建', async t => {
  const f = await fixture(t)
  await f.render({ state: null, onImportCookies() {}, importCookiesLabel: '导入登录' })
  assert.equal(f.newItem().disabled, false)
  assert.equal(f.first.querySelector('[role="menuitem"]')?.textContent, '导入登录')
  await f.click(f.newItem())
  assert.deepEqual(f.events, ['new'])
  assert.equal(f.region().hidden, true)
  assert.deepEqual(f.writes, [])
  await f.render({ canNewTab: false })
  assert.equal(f.newItem().disabled, true)
  await f.click(f.newItem())
  assert.deepEqual(f.events, ['new'])
})

test('标签方向键和关闭保持原动作，Escape 返回工具导航并归还焦点', async t => {
  const f = await fixture(t, { browserTabsExpanded: true })
  const tab = f.first.querySelector<HTMLButtonElement>('[role="tab"]')!
  await React.act(async () => { tab.focus(); tab.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  assert.ok(f.events.includes('select:two'))
  const second = f.first.querySelector<HTMLButtonElement>('[data-browser-tab="two"] [role="tab"]')!
  assert.equal(second.getAttribute('aria-selected'), 'true')
  await f.click(f.first.querySelector<HTMLButtonElement>('[data-browser-tab="two"] .design-browser-tab-close')!)
  assert.ok(f.events.includes('close:two'))
  await React.act(async () => { second.focus(); second.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.equal(f.region().hidden, true)
  assert.equal(document.activeElement, f.toggle())
  assert.ok(!f.events.includes('navigate'))
})

test('记住手动选择并校验恢复值，工作台广播只更新显示而不回写', async t => {
  const f = await fixture(t, { browserTabsExpanded: true })
  assert.equal(f.region().hidden, false)
  await f.click(f.toggle())
  assert.equal(f.saved.browserTabsExpanded, false)
  await React.act(async () => f.usePrefs.getState().hydrate())
  assert.equal(f.region().hidden, true)
  for (const value of ['true', 1, null, undefined]) {
    f.saved.browserTabsExpanded = value
    await React.act(async () => f.usePrefs.getState().hydrate())
    assert.equal(f.region().hidden, true)
  }
  const before = f.writes.length
  await React.act(async () => f.listeners[0]({ browserTabsExpanded: true }))
  assert.equal(f.region().hidden, false)
  assert.equal(f.writes.length, before)
})

test('导航专用的幻灯片不新增标签开关、标签页头或新建入口', async t => {
  const f = await fixture(t, { browserTabsExpanded: true })
  await f.render({ navigationOnly: true })
  assert.equal(f.first.querySelector('.browser-tabs-toggle'), null)
  assert.equal(f.first.querySelector('.browser-tabs-region'), null)
  assert.equal(f.newItem(), null)
  assert.equal(f.tools().hidden, false)
  assert.ok(f.first.querySelector('.design-browser-address'))
})

test('多个面板的标签只进入各自页头，不串用其他面板的标签', async t => {
  const f = await fixture(t, { browserTabsExpanded: true }, true)
  const second = f.container.querySelector<HTMLElement>('[data-pane="second"]')!
  assert.equal(f.first.querySelectorAll('.workbench-header-slot [role="tab"]').length, 2)
  assert.equal(second.querySelectorAll('.workbench-header-slot [role="tab"]').length, 1)
  assert.equal(second.querySelector('.design-browser-tab')?.getAttribute('data-browser-tab'), 'other')
})

test('桌面宿主只接受布尔值的标签页头偏好，未知键仍拒绝', () => {
  const loader = createSourceLoader({ electron: {}, './ipc': {}, '@monkeyai/protocol': { ErrorCode: { invalidPrefs: 'invalid_prefs' } } })
  const { validatePrefsPatch } = loader.load(fileURLToPath(new URL('../../desktop/src/main/prefs.ts', import.meta.url)))
  for (const value of [true, false]) assert.deepEqual(validatePrefsPatch({ browserTabsExpanded: value }), { browserTabsExpanded: value })
  for (const value of ['true', 1, null, {}]) assert.throws(() => validatePrefsPatch({ browserTabsExpanded: value }), /invalid_prefs/)
  assert.throws(() => validatePrefsPatch({ machine_id: 'override' }), /invalid_prefs/)
})
