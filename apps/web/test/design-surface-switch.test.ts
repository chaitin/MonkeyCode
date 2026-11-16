/**
 * [INPUT]: 依赖真实工具装配、导航、浏览器工具栏与画布内容替身。
 * [OUTPUT]: 验证工具固定顺序、共用页头、单实例交换与关闭、节点预览路由、显式终端创建及面板内容保留。
 * [POS]: 设计内容接入统一工具面板的组合回归，不依赖原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act, type ReactNode } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import * as icons from '@hugeicons/core-free-icons'

function navigationLoader(dependencies: Record<string, unknown>) {
  return createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key.split('.').reduce<any>((value, part) => value?.[part], zhCN) ?? key }) },
    ...dependencies,
  })
}

test('PPT navigation keeps every tool mounted through pointer and keyboard focus', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = navigationLoader({})
  const { DesignSurfaceNavigation } = loader.load(loader.source('features/workspace/DesignSurfaceNavigation.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(DesignSurfaceNavigation, {
    active: 'canvas', terminalAvailable: false, onCanvas() {}, onBrowser() {}, onWorkspace() {},
  })))
  const nav = container.querySelector('nav')!
  assert.deepEqual([...nav.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['文件'])
  assert.deepEqual([...nav.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['画布', '浏览器', '终端'])
  const buttons = [...nav.querySelectorAll('button')]
  const browser = nav.querySelector<HTMLButtonElement>('[aria-label="浏览器"]')!
  await act(async () => browser.focus())
  assert.equal(document.activeElement, browser)
  await act(async () => { nav.querySelector<HTMLButtonElement>('[aria-label="文件"]')!.focus() })
  assert.deepEqual([...nav.querySelectorAll('button')], buttons, '焦点转移保留全部工具入口')
  await act(async () => { browser.dispatchEvent(new document.defaultView!.Event('pointerdown', { bubbles: true })) })
  assert.deepEqual([...nav.querySelectorAll('button')], buttons, '鼠标操作不切换导航的展开状态')
  assert.equal(nav.querySelector<HTMLButtonElement>('[aria-label="终端"]')!.disabled, true, '终端仍按真实能力禁用')
})


async function surfaceFixture(t: { after(fn: () => Promise<void>): void }, options: { platform?: string; design?: boolean; deck?: boolean; preview?: boolean; panels?: string[]; terminalAvailable?: boolean; remote?: boolean } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let visibility: ((target: any) => void) | undefined, research: ((target: any) => void) | undefined
  const reports: boolean[] = []
  let design = options.design ?? true
  let panels = options.panels ?? ['canvas'], revision = 1, mounts = 0, terminalOpens = 0
  const loader = navigationLoader({
    '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => null },
    '@/features/workspace/WorkspacePanel': { WorkspacePanel: ({ fixedTab, active }: { fixedTab: string; active: boolean }) => createElement('div', { 'data-workspace-tool': fixedTab, 'data-active': String(active) }, fixedTab) },
    '@/services/host': { windowTarget: () => options.remote ? { transport: 'relay' } : null, host: { platform: options.platform, browser: {
      onResearch: (listener: typeof research) => { research = listener; return () => { research = undefined } },
      onBuiltinVisibility: (listener: typeof visibility) => { visibility = listener; return () => { visibility = undefined } },
      reportBuiltinVisibility: async (_scope: unknown, visible: boolean) => { reports.push(visible) },
    } } },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/features/sessions/store': { useSessions: { getState: () => ({}) } },
    '@/entities/design-canvas/store': { useDesignCanvas: { getState: () => ({}) } },
    '@/features/workspace/useContextPanel': {},
    '@/services/terminal/index.ts': { clientTerminals: {
      subscribe: () => () => {}, snapshot: () => options.terminalAvailable ?? false,
      workspace: () => ({ firstOpen: async () => { terminalOpens++ }, report() {} }),
    } },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: BrowserProps) => renderBrowser(props, 'data-research-browser') },
    './DesignBrowserSurface': { DesignBrowserSurface: (props: BrowserProps) => renderBrowser(props, 'data-design-preview') },
  })
  type BrowserProps = { active: boolean; focusedNodeId?: string; deck?: boolean; surfaceNavigation?: ReactNode; navigationOnly?: boolean; onClosePanel?(): void }
  function renderBrowser({ active, focusedNodeId, deck, surfaceNavigation, navigationOnly, onClosePanel }: BrowserProps, marker: string) {
    const { BrowserChrome } = loader.load(loader.source('features/workspace/BrowserChrome.tsx'))
    return createElement('div', { 'data-browser-active': String(active), 'data-focused-node': focusedNodeId, 'data-deck': String(deck), [marker]: true }, createElement(BrowserChrome, {
      state: null, url: '', addressRef: { current: null }, tabs: [{ id: 'tab', title: '新标签页' }], activeTabId: 'tab',
      surfaceNavigation, navigationOnly, onClosePanel, bookmarked: false,
      onUrl() {}, onNavigate() {}, onAction() {}, onNewTab() {}, onSelectTab() {}, onCloseTab() {}, onCapture() {}, onOpenExternal() {}, onCopy() {},
    }))
  }
  const { SessionTools } = loader.load(loader.source('pages/SessionTools.tsx'))
  const lease = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  function Canvas({ onPreview }: { onPreview?(nodeId: string): void }) {
    const React = requireReact
    React.useEffect(() => { mounts++ }, [])
    return createElement('div', null,
      createElement('button', { onClick: () => onPreview?.('image') }, '预览图片'),
      createElement('textarea', { className: 'canvas-draft', defaultValue: '画布草稿' }))
  }
  const requireReact = await import('react')
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); lease.releaseEmbeddedBrowser('canvas:s'); dom.close() })
  const scope = { accountId: 'a', sessionId: 's' }
  const open = (tool: string) => { if (!panels.includes(tool)) panels = [...panels, tool]; render() }
  const close = (tool: string) => { panels = panels.filter(id => id !== tool); render() }
  const replace = (from: string, to: string) => { panels = panels.map(tool => tool === from ? to : tool === to ? from : tool); render() }
  const render = () => root.render(createElement(SessionTools, { design,
    sessionId: 's', scope, navigation: null, deck: options.deck ?? false, panels, onOpenPanel: open, onReplacePanel: replace, onClosePanel: close,
    ...(options.preview ? { preview: { designPath: '.monkeyai/design/s', nodes: [{ id: 'image', type: 'image' }, { id: 'slide', type: 'html', slideIndex: 1 }], revision, deck: Boolean(options.deck) } } : {}),
    children: createElement(Canvas),
  }))
  await act(async () => render())
  return { container, reports, lease, open: async (tool: string) => { await act(async () => open(tool)) }, close: async (tool: string) => { await act(async () => close(tool)) },
    update: async () => { revision++; await act(async () => render()) },
    setDesign: async (next: boolean) => { design = next; await act(async () => render()) },
    visibility: async (visible: boolean, sessionId = 's') => { await act(async () => visibility?.({ accountId: 'a', sessionId, visible })) },
    research: async (phase: string, sessionId = 's') => { await act(async () => research?.({ accountId: 'a', sessionId, url: 'https://example.com/source', phase })) },
    panels: () => panels, mounts: () => mounts, terminalOpens: () => terminalOpens }
}

test('remote design previews never claim or report the local session browser', async t => {
  const f = await surfaceFixture(t, { remote: true, preview: true, panels: ['canvas', 'browser'] })
  assert.ok(f.container.querySelector('[data-design-preview]'))
  assert.equal(f.lease.embeddedBrowserHolder(), null)
  assert.deepEqual(f.reports, [])
  await f.research('running')
  await f.visibility(false)
  assert.deepEqual(f.panels(), ['canvas', 'browser'])
  assert.equal(f.container.querySelector('[data-research-browser]'), null)
  await f.close('browser')
  await f.open('browser')
  assert.deepEqual(f.reports, [])
  assert.equal(f.lease.embeddedBrowserHolder(), null)
})

test('canvas, browser and files coexist; closing files never releases the visible browser or loses canvas drafts', async t => {
  const f = await surfaceFixture(t)
  const draft = f.container.querySelector<HTMLTextAreaElement>('.canvas-draft')!
  draft.value = '未保存的画布内容'
  await f.open('browser')
  await f.open('files')
  assert.equal(draft.closest('[hidden]'), null)
  assert.ok(f.container.querySelector('[data-workspace-tool="files"]'))
  assert.equal(f.lease.embeddedBrowserHolder(), 'canvas:s')
  await f.close('files')
  assert.equal(f.lease.embeddedBrowserHolder(), 'canvas:s')
  assert.ok(f.container.querySelector('[data-workspace-tool="files"]')?.closest('[hidden]'))
  await f.close('canvas')
  assert.ok(draft.closest('[hidden]'))
  await f.open('canvas')
  assert.equal(f.container.querySelector('.canvas-draft'), draft)
  assert.equal(draft.value, '未保存的画布内容')
  assert.equal(f.mounts(), 1)
  await f.close('browser')
  assert.equal(f.lease.embeddedBrowserHolder(), null)
  assert.equal(f.container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
})

test('visibility commands change only the browser and report manual state', async t => {
  const f = await surfaceFixture(t, { panels: ['canvas', 'files'] })
  assert.equal(f.reports.at(-1), false)
  await f.visibility(true, 'other')
  assert.equal(f.reports.at(-1), false)
  await f.visibility(true)
  assert.deepEqual(f.panels(), ['canvas', 'files', 'browser'])
  assert.equal(f.reports.at(-1), true)
  await f.visibility(false)
  assert.deepEqual(f.panels(), ['canvas', 'files'])
  assert.equal(f.reports.at(-1), false)
})

test('late research and canvas updates never reopen a closed panel or replace the chosen website', async t => {
  const f = await surfaceFixture(t, { deck: true, preview: true })
  await f.research('show')
  assert.deepEqual(f.panels(), ['canvas'])
  await f.visibility(true)
  assert.ok(f.container.querySelector('[data-research-browser]'))
  await f.research('done', 'other')
  await f.research('done')
  await f.update()
  assert.deepEqual(f.panels(), ['canvas', 'browser'])
  assert.ok(f.container.querySelector('[data-research-browser]'))
  assert.equal(f.container.querySelector('[data-design-preview]'), null)
  await f.close('browser')
  await f.research('show')
  assert.deepEqual(f.panels(), ['canvas'])
  await f.update()
  assert.deepEqual(f.panels(), ['canvas'])
})

for (const deck of [false, true]) for (const mode of ['plain', 'preview', 'research']) {
  test(`${deck ? 'PPT' : 'ordinary'} panels retain navigation and browser close in ${mode} mode`, async t => {
    const f = await surfaceFixture(t, { deck, preview: mode === 'preview', terminalAvailable: true, panels: ['canvas', 'files', 'terminal', 'browser'] })
    if (mode === 'research') await f.research('show')
    const pane = (tool: string) => f.container.querySelector<HTMLElement>(`section[data-tool="${tool}"]`)!
    const labels = { files: '文件', terminal: '终端', browser: '浏览器' }
    for (const [tool, label] of Object.entries(labels)) {
      const nav = pane(tool).querySelector('nav')!
      assert.ok(nav, `${label}不能因 PPT 精简模式丢掉导航`)
      const base = ['文件', '画布', '浏览器', '终端']
      assert.deepEqual([...nav.querySelectorAll('button')].map(button => button.textContent?.trim()), base, '切换选中项不改变工具顺序')
      assert.deepEqual([...nav.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['文件'])
      assert.equal(nav.querySelector(`button[aria-label="${label}"]`)?.getAttribute('aria-pressed'), 'true')
      assert.equal(pane(tool).querySelectorAll('.workbench-pane-header [aria-label^="关闭"]').length, 1, `${label}只保留一个共用面板关闭按钮`)
      assert.equal(pane(tool).querySelectorAll('.workbench-pane-content nav, .design-tool-close').length, 0, '内容区不重复导航或关闭入口')
      assert.equal(pane(tool).querySelector('.workbench-pane-drag'), null, '面板用导航交换内容，不再提供拖动入口')
    }
    assert.equal(f.terminalOpens(), 0, '恢复终端面板和展示导航不创建进程')
    assert.equal(pane('browser').querySelectorAll('[aria-label="新建标签页"]').length, deck ? 0 : 1, 'PPT 仍保留精简浏览器模式')
    await act(async () => pane('browser').querySelector<HTMLButtonElement>('.workbench-pane-actions [aria-label^="关闭"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'files', 'terminal'], '右上角只关闭浏览器')
    assert.ok(pane('browser').hidden)
    await act(async () => pane('files').querySelector<HTMLButtonElement>('nav [aria-label="浏览器"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'browser', 'terminal'], '左上角切换替换当前面板，不追加窗口')
    await act(async () => pane('browser').querySelector<HTMLButtonElement>('nav [aria-label="终端"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'terminal', 'browser'], '目标已打开时交换位置，不关闭其他面板')
    assert.equal(f.terminalOpens(), 0, '交换已经打开的终端不创建新的终端意图')
    await act(async () => pane('terminal').querySelector<HTMLButtonElement>('nav [aria-label="画布"]')!.click())
    assert.deepEqual(f.panels(), ['terminal', 'canvas', 'browser'])
    assert.equal(f.mounts(), 1, '切换不重挂画布')
  })
}

test('PPT image preview opens the selected image instead of the delivery or slide list', async t => {
  const f = await surfaceFixture(t, { deck: true, preview: true, panels: ['canvas', 'files'] })
  await f.research('show')
  await act(async () => f.container.querySelector<HTMLButtonElement>('.workbench-pane-content button')!.click())
  const preview = f.container.querySelector('[data-design-preview]')!
  assert.equal(preview.getAttribute('data-focused-node'), 'image')
  assert.equal(preview.getAttribute('data-deck'), 'false', '图片不进入只包含幻灯片的预览列表')
  assert.equal(f.container.querySelector('[data-research-browser]'), null)
  assert.deepEqual(f.panels(), ['browser', 'files'], '图片预览打开浏览器并保留文件面板')
  assert.equal(f.mounts(), 1)
  for (const nav of f.container.querySelectorAll('nav.design-surface-navigation')) {
    assert.deepEqual([...nav.querySelectorAll('button')].map(button => button.textContent?.trim()), ['文件', '画布', '浏览器', '终端'])
  }
})

test('design tool navigation swaps existing panels and keeps the canvas draft', async t => {
  const f = await surfaceFixture(t, { panels: ['canvas', 'files'] })
  const draft = f.container.querySelector<HTMLTextAreaElement>('.canvas-draft')!
  draft.value = '未保存的画布'
  await act(async () => f.container.querySelector<HTMLButtonElement>('section[data-tool="canvas"] nav [aria-label="文件"]')!.click())
  assert.deepEqual(f.panels(), ['files', 'canvas'])
  assert.equal(f.container.querySelector('.canvas-draft'), draft)
  assert.equal(draft.value, '未保存的画布')
})


test('enabling design retains ordinary tool instances and their local scroll state', async t => {
  const f = await surfaceFixture(t, { design: false, panels: ['files', 'terminal'], terminalAvailable: true })
  const tools = ['files', 'terminal'].map(tool => f.container.querySelector<HTMLElement>(`[data-workspace-tool="${tool}"]`)!)
  tools.forEach((node, index) => { node.scrollTop = 100 + index })
  for (const design of [true, false, true]) {
    await f.setDesign(design)
    tools.forEach((node, index) => {
      assert.equal(f.container.querySelector(`[data-workspace-tool="${['files', 'terminal'][index]}"]`), node)
      assert.equal(node.scrollTop, 100 + index)
    })
  }
  assert.equal(f.terminalOpens(), 0, '专家变化不创建终端')
})


test('ordinary tools retain the personal browser entry on hosts without an embedded browser', async t => {
  const f = await surfaceFixture(t, { design: false, platform: 'ohos', panels: ['files'] })
  assert.ok(f.container.querySelector('button[aria-label="浏览器"]'), '普通任务仍可使用个人浏览器')
  await f.setDesign(true)
  assert.equal(f.container.querySelector('button[aria-label="浏览器"]'), null, '设计预览仍遵守应用内浏览器门禁')
})
