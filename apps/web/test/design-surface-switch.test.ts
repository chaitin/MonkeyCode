import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act, type ReactNode } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import * as icons from '@hugeicons/core-free-icons'
import type { DeliveryPreviewAction } from '../src/features/workspace/DesignSurfaceNavigation.tsx'

function navigationLoader(dependencies: Record<string, unknown>) {
  return createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key.split('.').reduce<any>((value, part) => value?.[part], zhCN) ?? key }) },
    ...dependencies,
  })
}

test('PPT navigation exposes preview and expands all auxiliary entries for keyboard users', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = navigationLoader({})
  const { DesignSurfaceNavigation } = loader.load(loader.source('features/workspace/DesignSurfaceNavigation.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(DesignSurfaceNavigation, {
    active: 'canvas', deck: true, terminalAvailable: false, onCanvas() {}, onBrowser() {}, onPreview() {}, onWorkspace() {},
  })))
  const nav = container.querySelector('nav')!
  assert.deepEqual([...nav.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['画布'])
  assert.deepEqual([...nav.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['预览', '浏览器', '文件', '变更', '终端'])
  assert.ok(nav.classList.contains('is-deck'), 'PPT 展开组获得额外浏览器入口所需的宽度')
  assert.equal(nav.classList.contains('is-keyboard-expanded'), false)
  const preview = nav.querySelector<HTMLButtonElement>('[aria-label="预览"]')!
  // jsdom 不模拟键盘输入模态，显式提供 :focus-visible 匹配以验证焦点处理。
  const matches = preview.matches.bind(preview)
  Object.defineProperty(preview, 'matches', { value: (selector: string) => selector === ':focus-visible' || matches(selector) })
  await act(async () => preview.focus())
  assert.equal(nav.classList.contains('is-keyboard-expanded'), true)
  await act(async () => { nav.querySelector<HTMLButtonElement>('[aria-label="文件"]')!.focus() })
  assert.equal(nav.classList.contains('is-keyboard-expanded'), true, 'Tab 切换到展开组后保持展开')
  await act(async () => { preview.dispatchEvent(new document.defaultView!.Event('pointerdown', { bubbles: true })) })
  assert.equal(nav.classList.contains('is-keyboard-expanded'), false, '鼠标点击不锁住展开态，交回 CSS 悬浮控制')
  assert.equal(nav.querySelector<HTMLButtonElement>('[aria-label="终端"]')!.disabled, true, '终端仍按真实能力禁用')
})


async function surfaceFixture(t: { after(fn: () => Promise<void>): void }, options: { deck?: boolean; preview?: boolean; panels?: string[]; terminalAvailable?: boolean } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let visibility: ((target: any) => void) | undefined, research: ((target: any) => void) | undefined
  const reports: boolean[] = []
  let panels = options.panels ?? ['canvas'], revision = 1, mounts = 0, previewed = 0, terminalOpens = 0
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {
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
      session: () => ({ firstOpen: async () => { terminalOpens++ }, report() {} }),
    } },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: BrowserProps) => renderBrowser(props, 'data-research-browser') },
    './DesignBrowserSurface': { DesignBrowserSurface: (props: BrowserProps) => renderBrowser(props, 'data-design-preview') },
  })
  type BrowserProps = { active: boolean; surfaceNavigation?: ReactNode; navigationOnly?: boolean; onClosePanel?(): void }
  function renderBrowser({ active, surfaceNavigation, navigationOnly, onClosePanel }: BrowserProps, marker: string) {
    const { DesignBrowserChrome } = loader.load(loader.source('features/workspace/DesignBrowserChrome.tsx'))
    return createElement('div', { 'data-browser-active': String(active), [marker]: true }, createElement(DesignBrowserChrome, {
      state: null, url: '', addressRef: { current: null }, tabs: [{ id: 'tab', title: '新标签页' }], activeTabId: 'tab',
      surfaceNavigation, navigationOnly, onClosePanel, bookmarked: false,
      onUrl() {}, onNavigate() {}, onAction() {}, onShowCanvas() {}, onNewTab() {}, onSelectTab() {}, onCloseTab() {}, onCapture() {}, onOpenExternal() {}, onCopy() {},
    }))
  }
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const lease = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  function Canvas({ renderSurfaceNavigation }: { renderSurfaceNavigation?: (action: DeliveryPreviewAction) => ReactNode }) {
    const React = requireReact
    React.useEffect(() => { mounts++ }, [])
    return createElement('div', null,
      renderSurfaceNavigation?.({ onClick: () => { previewed++ }, disabled: false, label: '预览' }),
      createElement('textarea', { className: 'canvas-draft', defaultValue: '画布草稿' }))
  }
  const requireReact = await import('react')
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); lease.releaseEmbeddedBrowser('canvas:s'); dom.close() })
  const scope = { accountId: 'a', sessionId: 's' }
  const open = (tool: string) => { if (!panels.includes(tool)) panels = [...panels, tool]; render() }
  const close = (tool: string) => { panels = panels.filter(id => id !== tool); render() }
  const replace = (from: string, to: string) => { panels = panels.includes(to) ? panels.filter(tool => tool !== from || tool === to) : panels.map(tool => tool === from ? to : tool); render() }
  const reorder = (next: string[]) => { panels = next; render() }
  const render = () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope, navigation: null, deck: options.deck ?? false, panels, onOpenPanel: open, onReplacePanel: replace, onClosePanel: close, onReorder: reorder,
    ...(options.preview ? { preview: { designPath: '.monkeyai/design/s', nodes: [], revision, deck: Boolean(options.deck) } } : {}),
    workspace: (tool: string, active: boolean) => createElement('div', { 'data-workspace-tool': tool, 'data-active': String(active) }, tool),
    children: createElement(Canvas),
  }))
  await act(async () => render())
  return { container, reports, lease, open: async (tool: string) => { await act(async () => open(tool)) }, close: async (tool: string) => { await act(async () => close(tool)) },
    update: async () => { revision++; await act(async () => render()) },
    visibility: async (visible: boolean, sessionId = 's') => { await act(async () => visibility?.({ accountId: 'a', sessionId, visible })) },
    research: async (phase: string, sessionId = 's') => { await act(async () => research?.({ accountId: 'a', sessionId, url: 'https://example.com/source', phase })) },
    panels: () => panels, mounts: () => mounts, previewed: () => previewed, terminalOpens: () => terminalOpens }
}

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
    const f = await surfaceFixture(t, { deck, preview: mode === 'preview', terminalAvailable: true, panels: ['canvas', 'files', 'changes', 'terminal', 'browser'] })
    if (mode === 'research') await f.research('show')
    const pane = (tool: string) => f.container.querySelector<HTMLElement>(`section[data-tool="${tool}"]`)!
    const labels = { files: '文件', changes: '变更', terminal: '终端', browser: '浏览器' }
    for (const [tool, label] of Object.entries(labels)) {
      const nav = pane(tool).querySelector('nav')!
      assert.ok(nav, `${label}不能因 PPT 精简模式丢掉导航`)
      const base = ['画布', ...(deck ? ['预览'] : []), '浏览器', '文件', '变更', '终端']
      assert.deepEqual([...nav.querySelectorAll('button')].map(button => button.textContent?.trim()), [label, ...base.filter(item => item !== label)], '当前项在最前，其余保持相对顺序')
      assert.deepEqual([...nav.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), [label])
      assert.equal(nav.querySelector(`button[aria-label="${label}"]`)?.getAttribute('aria-pressed'), 'true')
      assert.equal(pane(tool).querySelectorAll('.design-tool-close').length, 1, `${label}只保留一个面板关闭按钮`)
    }
    assert.equal(f.terminalOpens(), 0, '恢复终端面板和展示导航不创建进程')
    assert.equal(pane('browser').querySelectorAll('.design-browser-tab-add').length, deck ? 0 : 1, 'PPT 仍保留精简浏览器模式')
    await act(async () => pane('browser').querySelector<HTMLButtonElement>('.design-tool-close')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'files', 'changes', 'terminal'], '右上角只关闭浏览器')
    assert.ok(pane('browser').hidden)
    await act(async () => pane('files').querySelector<HTMLButtonElement>('nav [aria-label="浏览器"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'browser', 'changes', 'terminal'], '左上角切换替换当前面板，不追加窗口')
    await act(async () => pane('browser').querySelector<HTMLButtonElement>('nav [aria-label="终端"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'changes', 'terminal'], '目标已打开时不重复面板')
    assert.equal(f.terminalOpens(), 1, '只有显式选择终端才创建意图')
    await act(async () => pane('terminal').querySelector<HTMLButtonElement>('nav [aria-label="画布"]')!.click())
    assert.deepEqual(f.panels(), ['canvas', 'changes'])
    assert.equal(f.mounts(), 1, '切换不重挂画布')
  })
}

test('PPT preview keeps its actual action and delivery files can remain beside the canvas', async t => {
  const f = await surfaceFixture(t, { deck: true, panels: ['canvas', 'files'] })
  const preview = f.container.querySelector<HTMLButtonElement>('section[data-tool="canvas"] [aria-label="预览"]')!
  await act(async () => preview.click())
  assert.equal(f.previewed(), 1)
  assert.ok(f.container.querySelector('[data-workspace-tool="files"]'))
  assert.equal(f.container.querySelector('.canvas-draft')?.closest('[hidden]'), null)
  assert.ok(f.container.querySelector('.design-surface-navigation'), 'PPT 画布保留实际预览操作与共用导航')
  assert.deepEqual(f.panels(), ['canvas', 'files'], '预览动作不关闭交付文件面板')
})
