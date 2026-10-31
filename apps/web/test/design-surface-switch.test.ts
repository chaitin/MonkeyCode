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


async function surfaceFixture(t: { after(fn: () => Promise<void>): void }, options: { deck?: boolean; preview?: boolean; panels?: string[] } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let visibility: ((target: any) => void) | undefined, research: ((target: any) => void) | undefined
  const reports: boolean[] = []
  let panels = options.panels ?? ['canvas'], revision = 1, mounts = 0, previewed = 0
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
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => null } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active }: { active: boolean }) => createElement('div', { 'data-browser-active': String(active), 'data-research-browser': true }) },
    './DesignBrowserSurface': { DesignBrowserSurface: ({ active }: { active: boolean }) => createElement('div', { 'data-browser-active': String(active), 'data-design-preview': true }) },
  })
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
    panels: () => panels, mounts: () => mounts, previewed: () => previewed }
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

test('PPT preview keeps its actual action and delivery files can remain beside the canvas', async t => {
  const f = await surfaceFixture(t, { deck: true, panels: ['canvas', 'files'] })
  const preview = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '预览')!
  await act(async () => preview.click())
  assert.equal(f.previewed(), 1)
  assert.ok(f.container.querySelector('[data-workspace-tool="files"]'))
  assert.equal(f.container.querySelector('.canvas-draft')?.closest('[hidden]'), null)
  assert.ok(f.container.querySelector('.design-surface-navigation'), 'PPT 画布保留实际预览操作与共用导航')
  assert.deepEqual(f.panels(), ['canvas', 'files'], '预览动作不关闭交付文件面板')
})
