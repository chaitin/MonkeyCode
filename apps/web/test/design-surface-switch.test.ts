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
  assert.deepEqual([...nav.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['画布', '预览'])
  assert.deepEqual([...nav.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['浏览器', '变更', '文件', '终端'])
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

function toggleButton(container: HTMLElement): HTMLButtonElement {
  const browser = container.querySelector('.design-surface-pane.is-browser:not([hidden]), .design-surface-pane.is-preview:not([hidden])')
  return container.querySelector(`${browser ? '.design-surface-pane:not([hidden])' : '.design-surface-switch'} [aria-label="${browser ? '画布' : '浏览器'}"]`) as HTMLButtonElement
}

test('canvas and browser switch keeps a single embedded browser lease', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = navigationLoader({
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active, surfaceNavigation }: { active: boolean; surfaceNavigation?: ReactNode }) => createElement('div', { 'data-browser-active': String(active) }, surfaceNavigation) },
    '@/features/workspace/workspace.css': {},
    './DesignArtifactPreview': { DesignArtifactPreview: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { embeddedBrowserHolder, releaseEmbeddedBrowser } = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  releaseEmbeddedBrowser(embeddedBrowserHolder() ?? '')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    releaseEmbeddedBrowser('canvas:s')
    dom.close()
  })
  await act(async () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's',
    scope: { accountId: 'a', sessionId: 's' },
    navigation: null,
    children: createElement('div', { className: 'canvas-child' }, 'canvas'),
  })))
  const toggle = () => toggleButton(container)
  assert.equal(toggle().textContent, '浏览器')
  assert.equal(container.querySelector('.canvas-child')?.textContent, 'canvas')
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
  assert.equal(embeddedBrowserHolder(), null)

  await act(async () => { toggle().click() })
  assert.equal(toggle().textContent, '画布')
  assert.equal(container.querySelector('.design-surface-pane.is-browser')?.hasAttribute('hidden'), false)
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]')?.className, 'design-surface-pane')
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'true')
  assert.equal(embeddedBrowserHolder(), 'canvas:s')

  await act(async () => { toggle().click() })
  assert.equal(embeddedBrowserHolder(), null)
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
})

test('agent visibility commands switch the built-in browser and renderer reports manual state', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let visibility: ((target: { accountId: string; sessionId: string; visible: boolean }) => void) | undefined
  const reports: boolean[] = []
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {
      onResearch: () => () => {},
      onBuiltinVisibility: (listener: typeof visibility) => { visibility = listener; return () => { visibility = undefined } },
      reportBuiltinVisibility: async (_scope: unknown, visible: boolean) => { reports.push(visible) },
    } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active, surfaceNavigation }: { active: boolean; surfaceNavigation?: ReactNode }) => createElement('div', { 'data-browser-active': String(active) }, surfaceNavigation) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { releaseEmbeddedBrowser } = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    releaseEmbeddedBrowser('canvas:s')
    dom.close()
  })
  await act(async () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, children: createElement('div', null, 'canvas'),
  })))
  assert.equal(reports.at(-1), false)
  const toggle = () => toggleButton(container)

  await act(async () => { visibility?.({ accountId: 'a', sessionId: 's', visible: true }) })
  assert.equal(toggle().textContent, '画布')
  assert.equal(reports.at(-1), true)

  await act(async () => { visibility?.({ accountId: 'a', sessionId: 's', visible: false }) })
  assert.equal(toggle().textContent, '浏览器')
  assert.equal(reports.at(-1), false)
})

test('canvas updates preserve the foreground browser chosen by the user', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let research: ((target: { accountId: string; sessionId: string; url: string; phase?: 'show' | 'done' }) => void) | undefined
  const loader = navigationLoader({
    '@/services/host': { host: { browser: { onResearch: (listener: typeof research) => { research = listener; return () => { research = undefined } } } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ surfaceNavigation }: { surfaceNavigation?: ReactNode }) => createElement('div', { 'data-web-page': 'true' }, surfaceNavigation) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: ({ surfaceNavigation }: { surfaceNavigation?: ReactNode }) => createElement('div', { 'data-design-preview': 'true' }, surfaceNavigation) },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { releaseEmbeddedBrowser } = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    releaseEmbeddedBrowser('canvas:s')
    dom.close()
  })
  const render = (revision: number) => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's',
    scope: { accountId: 'a', sessionId: 's' },
    navigation: null,
    preview: { designPath: '.monkeyai/design', nodes: [], revision, deck: false },
    children: createElement('div', { className: 'canvas-child' }, 'canvas'),
  }))
  await act(async () => render(1))
  const toggle = () => toggleButton(container)

  await act(async () => { toggle().click() })
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/source', phase: 'show' }) })
  assert.equal(toggle().textContent, '画布')

  await act(async () => render(2))
  assert.equal(toggle().textContent, '画布')
  assert.ok(container.querySelector('[data-web-page]'))
  assert.ok(container.querySelector('.canvas-child')?.closest('[hidden]'))
  await act(async () => { toggle().click() })
  await act(async () => render(3))
  assert.equal(toggle().textContent, '浏览器')
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]'), null)
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/next', phase: 'show' }) })
  assert.equal(toggle().textContent, '浏览器', 'late research notifications cannot reopen the manually closed browser')
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]'), null)
})

test('ppt research keeps the foreground page when search finishes until the user closes it', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let research: ((target: { accountId: string; sessionId: string; url: string; phase?: 'show' | 'done' }) => void) | undefined
  let visibility: ((target: { accountId: string; sessionId: string; visible: boolean }) => void) | undefined
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {
      onResearch: (listener: typeof research) => { research = listener; return () => { research = undefined } },
      onBuiltinVisibility: (listener: typeof visibility) => { visibility = listener; return () => { visibility = undefined } },
    } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active, surfaceNavigation }: { active: boolean; surfaceNavigation?: ReactNode }) => createElement('div', { 'data-browser-active': String(active), 'data-web-page': 'true' }, surfaceNavigation) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: ({ surfaceNavigation }: { surfaceNavigation?: ReactNode }) => createElement('div', { 'data-design-preview': 'true' }, surfaceNavigation) },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { releaseEmbeddedBrowser } = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    releaseEmbeddedBrowser('canvas:s')
    dom.close()
  })
  await act(async () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's',
    scope: { accountId: 'a', sessionId: 's' },
    navigation: null,
    preview: { designPath: '.monkeyai/design', nodes: [], deck: true },
    children: createElement('div', { className: 'canvas-child' }, 'canvas'),
  })))
  const toggle = () => [...container.querySelectorAll<HTMLButtonElement>('.design-surface-navigation [aria-label="画布"]')].find(button => !button.closest('[hidden]'))!
  assert.equal(toggle(), undefined, 'PPT 画布不显示冗余画布导航，由画布组件提供左上角预览')
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/source', phase: 'show' }) })
  assert.equal(toggle(), undefined)
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]'), null, 'research does not open the browser without a user action')

  await act(async () => { visibility?.({ accountId: 'a', sessionId: 's', visible: true }) })
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://www.pinterest.com/', phase: 'show' }) })
  assert.equal(toggle().textContent, '画布')
  assert.ok(container.querySelector('[data-web-page]'))
  assert.equal(container.querySelector('[data-design-preview]'), null)

  await act(async () => { toggle().click() })
  await act(async () => { visibility?.({ accountId: 'a', sessionId: 's', visible: true }) })
  assert.ok(container.querySelector('[data-web-page]'), 'returning from the canvas keeps the website instead of switching to the PPTX preview')
  assert.equal(container.querySelector('[data-design-preview]'), null)

  await act(async () => { research?.({ accountId: 'a', sessionId: 'other', url: 'https://www.baidu.com/s?wd=other', phase: 'done' }) })
  assert.equal(toggle().textContent, '画布', 'another session finishing search does not leave this browser')

  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/source', phase: 'done' }) })
  assert.equal(toggle().textContent, '画布')
  assert.ok(container.querySelector('[data-web-page]'), 'search completion must not collapse the user’s browser or replace the source')
  await act(async () => { toggle().click() })
  assert.equal(toggle(), undefined, '返回 PPT 画布后不再显示画布导航')
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]'), null)
})

test('opening a file replaces the main surface without remounting the canvas or retaining its native browser', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const reports: boolean[] = []
  let canvasMounts = 0
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {
      reportBuiltinVisibility: async (_scope: unknown, visible: boolean) => { reports.push(visible) },
    } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active, surfaceNavigation }: { active: boolean; surfaceNavigation?: ReactNode }) => createElement('div', { 'data-browser-active': String(active) }, surfaceNavigation) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const { embeddedBrowserHolder } = loader.load(loader.source('features/workspace/embedded-browser-lease.ts'))
  const { useEffect } = await import('react')
  function Canvas() {
    useEffect(() => { canvasMounts++ }, [])
    return createElement('textarea', { className: 'canvas-draft', defaultValue: 'Original' })
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const scope = { accountId: 'a', sessionId: 's' }
  let workspaceOpen = false
  const render = () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope, navigation: null, children: createElement(Canvas),
    workspace: workspaceOpen ? (navigation: ReactNode) => createElement('div', { 'data-file-preview': true }, navigation, 'presentation.pptx') : undefined,
    onCloseWorkspace: () => { workspaceOpen = false; render() },
  }))
  await act(async () => render())
  const draft = container.querySelector<HTMLTextAreaElement>('.canvas-draft')!
  draft.value = 'Keep this unsaved design'
  await act(async () => { (toggleButton(container)).click() })
  assert.equal(embeddedBrowserHolder(), 'canvas:s')
  workspaceOpen = true
  await act(async () => render())
  assert.ok(container.querySelector('.design-session-canvas > .is-workspace [data-file-preview]'))
  assert.ok(draft.closest('[hidden]'), '文件查看器替换画布位置，不与画布并排')
  assert.equal(embeddedBrowserHolder(), null)
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
  assert.equal(canvasMounts, 1)
  await act(async () => { (container.querySelector('[data-file-preview] [aria-label="画布"]') as HTMLButtonElement).click() })
  assert.equal(container.querySelector('[data-file-preview]'), null)
  assert.equal(container.querySelector('.canvas-draft'), draft)
  assert.equal(draft.value, 'Keep this unsaved design')
  assert.equal(draft.closest('[hidden]'), null)
  assert.equal(reports.at(-1), false)
  assert.equal(canvasMounts, 1)
})

test('PPT delivery and canvas share preview and expandable workspace navigation without losing drafts', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let opened = 0, previewed = 0
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {} } },
    '@/services/terminal/index.ts': { clientTerminals: {
      subscribe: () => () => {}, snapshot: () => true,
      session: () => ({ firstOpen: async () => { opened++ }, report: () => {} }),
    } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ surfaceNavigation }: { surfaceNavigation: ReactNode }) => createElement('div', { 'data-ppt-browser': true }, surfaceNavigation) },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  let workspaceOpen = true
  let workspaceTab: 'files' | 'changes' | 'terminal' = 'files'
  const selected: string[] = []
  function Canvas({ renderSurfaceNavigation }: { renderSurfaceNavigation?: (action: DeliveryPreviewAction) => ReactNode }) {
    return createElement('div', null,
      createElement('div', { className: 'design-surface-switch' }, renderSurfaceNavigation?.({ onClick: () => { previewed++ }, disabled: false, label: '预览' })),
      createElement('textarea', { className: 'canvas-draft', defaultValue: '保留画布草稿' }))
  }
  const render = () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, deck: true,
    workspaceTab, workspaceFile: workspaceTab === 'files' && selected.length === 0 ? { source: 'workspace', path: 'presentation.pptx', mode: 'preview' } : null,
    onShowWorkspace: (tab: 'files' | 'changes' | 'terminal') => { selected.push(tab); workspaceTab = tab; workspaceOpen = true; render() },
    workspace: workspaceOpen ? (navigation: ReactNode) => createElement('div', { 'data-delivery-preview': true }, navigation, 'presentation.pptx') : undefined,
    onCloseWorkspace: () => { workspaceOpen = false; render() },
    children: createElement(Canvas),
  }))
  await act(async () => render())
  const navigation = container.querySelector('[data-delivery-preview] .design-surface-navigation')!
  assert.deepEqual([...navigation.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['画布', '预览'])
  assert.deepEqual([...navigation.querySelectorAll('.design-surface-secondary button')].map(button => button.textContent?.trim()), ['浏览器', '变更', '文件', '终端'])
  assert.equal(opened, 0, '展示完整导航不创建终端')
  assert.equal(navigation.querySelector('[aria-label="画布"]')?.getAttribute('aria-pressed'), 'false')
  assert.equal(navigation.querySelector('[aria-label="预览"]')?.getAttribute('aria-pressed'), 'true')
  const draft = container.querySelector<HTMLTextAreaElement>('.canvas-draft')!
  draft.value = '未保存的编辑内容'
  await act(async () => { (navigation.querySelector('[aria-label="预览"]') as HTMLButtonElement).click() })
  assert.ok(container.querySelector('[data-delivery-preview]'), '当前预览按钮不切走文件页面')
  await act(async () => { (navigation.querySelector('[aria-label="画布"]') as HTMLButtonElement).click() })
  assert.equal(container.querySelector('[data-delivery-preview]'), null)
  assert.equal(container.querySelector('.canvas-draft'), draft)
  assert.equal(draft.closest('[hidden]'), null)
  assert.equal(draft.value, '未保存的编辑内容')
  const canvasNavigation = () => container.querySelector('.design-surface-pane:not([hidden]) .design-surface-navigation')!
  assert.equal(canvasNavigation().querySelector('[aria-label="画布"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(canvasNavigation().querySelector('[aria-label="预览"]')?.getAttribute('aria-pressed'), 'false')
  await act(async () => { (canvasNavigation().querySelector('[aria-label="预览"]') as HTMLButtonElement).click() })
  assert.equal(previewed, 1, '画布预览按钮使用真实预览操作回调')
  await act(async () => { (canvasNavigation().querySelector('[aria-label="浏览器"]') as HTMLButtonElement).click() })
  assert.ok(container.querySelector('.design-surface-pane:not([hidden]) [data-ppt-browser]'))
  assert.equal(canvasNavigation().querySelector('[aria-label="浏览器"]')?.getAttribute('aria-pressed'), 'true')
  await act(async () => { (canvasNavigation().querySelector('[aria-label="画布"]') as HTMLButtonElement).click() })
  for (const [label, tab] of [['变更', 'changes'], ['文件', 'files'], ['终端', 'terminal']] as const) {
    await act(async () => { (canvasNavigation().querySelector(`[aria-label="${label}"]`) as HTMLButtonElement).click() })
    assert.equal(selected.at(-1), tab)
    const workspaceNavigation = container.querySelector('[data-delivery-preview] .design-surface-navigation')!
    assert.deepEqual([...workspaceNavigation.querySelectorAll(':scope > button')].map(button => button.textContent?.trim()), ['画布', label], '当前页面常驻第二位，不会随悬浮收起')
    assert.ok(workspaceNavigation.querySelector('.design-surface-secondary [aria-label="预览"]'), '预览移入展开组')
    assert.equal(workspaceNavigation.querySelector(`[aria-label="${label}"]`)?.getAttribute('aria-pressed'), 'true')
    assert.equal(workspaceNavigation.querySelector('[aria-label="预览"]')?.getAttribute('aria-pressed'), 'false')
    await act(async () => { (workspaceNavigation.querySelector('[aria-label="画布"]') as HTMLButtonElement).click() })
  }
  assert.equal(opened, 1, '仅主动选择终端时创建一次')
  assert.equal(draft.value, '未保存的编辑内容')
})

test('shared navigation restores a terminal without creating one until the user explicitly selects it', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let opened = 0
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {} } },
    '@/services/terminal/index.ts': { clientTerminals: {
      subscribe: () => () => {}, snapshot: () => true,
      session: () => ({ firstOpen: async () => { opened++ }, report: () => {} }),
    } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => null },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  let workspaceOpen = true
  const render = () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, workspaceTab: 'terminal',
    onShowWorkspace: (tab: string) => { assert.equal(tab, 'terminal'); workspaceOpen = true; render() },
    onCloseWorkspace: () => { workspaceOpen = false; render() },
    workspace: workspaceOpen ? (navigation: ReactNode) => createElement('div', { className: 'terminal-view' }, navigation) : undefined,
    children: createElement('textarea', { defaultValue: '保留画布草稿' }),
  }))
  await act(async () => render())
  assert.equal(opened, 0, '恢复已打开的终端不创建新进程')
  assert.equal(container.querySelector('.terminal-view [aria-label="终端"]')?.getAttribute('aria-pressed'), 'true')
  await act(async () => { (container.querySelector('.terminal-view [aria-label="画布"]') as HTMLButtonElement).click() })
  assert.equal(opened, 0)
  await act(async () => { (container.querySelector('.design-surface-switch [aria-label="终端"]') as HTMLButtonElement).click() })
  assert.equal(opened, 1)
  assert.ok(container.querySelector('.terminal-view'))
  assert.equal(container.querySelector('textarea')?.value, '保留画布草稿')
})

test('PPT without generated pages also leaves the top-left entry to the canvas preview action', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = navigationLoader({
    '@/services/host': { host: { browser: {} } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => null },
    './DesignBrowserSurface': { DesignBrowserSurface: () => null },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(DesignSessionCanvas, {
    sessionId: 's', scope: { accountId: 'a', sessionId: 's' }, navigation: null, deck: true,
    onShowWorkspace: () => { throw new Error('PPT 不应出现通用工作区入口') }, children: createElement('div'),
  })))
  assert.equal(container.querySelector('.design-surface-switch'), null, 'PPT 不生成会遮挡左上角预览的画布导航')
  assert.equal(container.querySelector('.design-surface-pane:not([hidden]) [aria-label="浏览器"]'), null)
})
