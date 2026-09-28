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
  const tabs = () => [...container.querySelectorAll('[role="tab"]')] as HTMLButtonElement[]
  assert.equal(tabs()[0]?.getAttribute('aria-pressed'), 'true')
  assert.equal(tabs()[1]?.textContent, '浏览器')
  assert.equal(container.querySelector('.canvas-child')?.textContent, 'canvas')
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
  assert.equal(embeddedBrowserHolder(), null)

  await act(async () => { tabs()[1]?.click() })
  assert.equal(tabs()[1]?.getAttribute('aria-pressed'), 'true')
  assert.equal(container.querySelector('.design-surface-pane.is-browser')?.hasAttribute('hidden'), false)
  assert.equal(container.querySelector('.canvas-child')?.closest('[hidden]')?.className, 'design-surface-pane')
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'true')
  assert.equal(embeddedBrowserHolder(), 'canvas:s')

  await act(async () => { tabs()[0]?.click() })
  assert.equal(embeddedBrowserHolder(), null)
  assert.equal(container.querySelector('[data-browser-active]')?.getAttribute('data-browser-active'), 'false')
})
