import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('canvas and browser switch keeps a single embedded browser lease', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active }: { active: boolean }) => createElement('div', { 'data-browser-active': String(active) }) },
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
  const toggle = () => container.querySelector('.design-surface-switch button') as HTMLButtonElement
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
  const loader = createSourceLoader({
    '@/services/host': { host: { browser: {
      onResearch: () => () => {},
      onBuiltinVisibility: (listener: typeof visibility) => { visibility = listener; return () => { visibility = undefined } },
      reportBuiltinVisibility: async (_scope: unknown, visible: boolean) => { reports.push(visible) },
    } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active }: { active: boolean }) => createElement('div', { 'data-browser-active': String(active) }) },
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
  const toggle = () => container.querySelector('.design-surface-switch button') as HTMLButtonElement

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
  const loader = createSourceLoader({
    '@/services/host': { host: { browser: { onResearch: (listener: typeof research) => { research = listener; return () => { research = undefined } } } } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => createElement('div', { 'data-web-page': 'true' }) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: () => createElement('div', { 'data-design-preview': 'true' }) },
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
  const toggle = () => container.querySelector('.design-surface-switch button') as HTMLButtonElement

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
  const loader = createSourceLoader({
    '@/services/host': { host: { browser: { onResearch: (listener: typeof research) => { research = listener; return () => { research = undefined } } } } },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ active }: { active: boolean }) => createElement('div', { 'data-browser-active': String(active), 'data-web-page': 'true' }) },
    '@/features/workspace/workspace.css': {},
    './DesignBrowserSurface': { DesignBrowserSurface: () => createElement('div', { 'data-design-preview': 'true' }) },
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
  const toggle = () => container.querySelector('.design-surface-switch button') as HTMLButtonElement
  assert.equal(toggle().textContent, '浏览器')
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/source', phase: 'show' }) })
  assert.equal(toggle().textContent, '浏览器', 'research does not open the browser without a user action')

  await act(async () => { toggle().click() })
  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://www.pinterest.com/', phase: 'show' }) })
  assert.equal(toggle().textContent, '画布')
  assert.ok(container.querySelector('[data-web-page]'))
  assert.equal(container.querySelector('[data-design-preview]'), null)

  await act(async () => { toggle().click() })
  await act(async () => { toggle().click() })
  assert.ok(container.querySelector('[data-web-page]'), 'returning from the canvas keeps the website instead of switching to the PPTX preview')
  assert.equal(container.querySelector('[data-design-preview]'), null)

  await act(async () => { research?.({ accountId: 'a', sessionId: 'other', url: 'https://www.baidu.com/s?wd=other', phase: 'done' }) })
  assert.equal(toggle().textContent, '画布', 'another session finishing search does not leave this browser')

  await act(async () => { research?.({ accountId: 'a', sessionId: 's', url: 'https://example.com/source', phase: 'done' }) })
  assert.equal(toggle().textContent, '画布')
  assert.ok(container.querySelector('[data-web-page]'), 'search completion must not collapse the user’s browser or replace the source')
  await act(async () => { toggle().click() })
  assert.equal(toggle().textContent, '浏览器')
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]'), null)
})
