import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const scope = { accountId: 'account', sessionId: 'session' }
const nodes = [{ id: 'page', type: 'html', title: '首页', entry: 'artifacts/page/index.html' }]

test('web prototype and PPTX categories are selectable design modes', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const choices: string[] = []
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children), DialogContent: 'div', DialogDescription: 'div', DialogTitle: 'div' },
    '@/features/sessions/store': { useSessions: () => null },
  })
  const { DesignCategoryPicker, DesignExamples } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCategoryPicker, { onPrimaryChange: (primary: string) => choices.push(primary) })))
  const buttons = [...container.querySelectorAll('button')]
  for (const [label, route] of [['design.prototypeDesign', 'prototype'], ['design.pptxDesign', 'pptx']]) {
    const button = buttons.find(item => item.textContent === label)!
    assert.equal(button.disabled, false)
    await React.act(async () => button.click())
    assert.equal(choices.at(-1), route)
  }
  for (const designType of ['prototype', 'slide_deck', 'image']) {
    await React.act(async () => root.render(React.createElement(DesignExamples, {
      value: { designType, templateRef: null }, catalog: { templates: [] }, loading: false, onChange: () => {}, onUse: () => {},
    })))
    assert.equal(container.querySelector('.design-examples')?.getAttribute('data-design-type'), designType)
  }
})

test('prototype template plays video only on hover and keeps manual playback in details', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const item = { ref: { id: 'animated', kind: 'template' }, name: '动画网页', description: '', previewUrl: 'https://example.test/poster.png', previewVideoUrl: 'https://example.test/preview.mp4' }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children), DialogContent: 'div', DialogDescription: 'div', DialogTitle: 'div' },
    '@/features/sessions/store': { useSessions: (selector: (state: unknown) => unknown) => selector({ designCatalogDetail: async () => item }) },
  })
  const { DesignExamples } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (designType: string) => React.act(async () => root.render(React.createElement(DesignExamples, {
    value: { designType, templateRef: null }, catalog: { templates: [item] }, loading: false, onChange: () => {}, onUse: () => {},
  })))
  await render('prototype')
  const preview = container.querySelector('.design-example-preview')!
  assert.equal(preview.querySelector('video'), null)
  await React.act(async () => preview.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
  const hoverVideo = preview.querySelector('video')!
  assert.equal(hoverVideo?.getAttribute('src'), item.previewVideoUrl)
  assert.equal(hoverVideo?.muted, true)
  assert.equal(hoverVideo?.loop, true)
  await React.act(async () => preview.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })))
  assert.equal(preview.querySelector('video'), null)
  await React.act(async () => (container.querySelector('.design-example-card') as HTMLButtonElement).click())
  const detailVideo = container.querySelector<HTMLVideoElement>('.design-example-detail-media video')!
  assert.equal(detailVideo?.getAttribute('src'), item.previewVideoUrl)
  assert.equal(detailVideo?.controls, true)
  assert.equal(detailVideo?.autoplay, false)
  await React.act(async () => detailVideo.dispatchEvent(new window.Event('error')))
  assert.ok(container.querySelector('.design-example-detail-media img'), 'broken video falls back to poster')
  await render('slide_deck')
  await React.act(async () => container.querySelector('.design-example-preview')!.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
  assert.equal(container.querySelector('.design-example-preview video'), null, 'hover playback is limited to webpage prototypes')
})

test('design preview is a separate surface and releases its renderer when leaving', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/features/workspace/BrowserPane': { BrowserPane: () => null },
    '@/features/workspace/embedded-browser-lease': { claimEmbeddedBrowser: () => {}, releaseEmbeddedBrowser: () => {} },
    './DesignArtifactPreview': { DesignArtifactPreview: () => React.createElement('div', { 'data-testid': 'preview-renderer' }) },
  })
  const { DesignSessionCanvas } = loader.load(loader.source('pages/DesignSessionCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignSessionCanvas, {
    sessionId: 'session', scope, navigation: null, preview: { designPath: '.monkeyai/design/1', nodes, deck: false },
  }, React.createElement('div', { 'data-testid': 'canvas' }))))
  assert.equal(container.querySelector('[data-testid="preview-renderer"]'), null)
  const previewTab = [...container.querySelectorAll('[role="tab"]')].find(tab => tab.textContent?.includes('原型预览')) as HTMLButtonElement
  await React.act(async () => previewTab.click())
  assert.ok(container.querySelector('[data-testid="preview-renderer"]'))
  assert.ok(container.querySelector('[data-testid="canvas"]'), 'switching views preserves the canvas')
  await React.act(async () => (container.querySelector('[aria-label="画布"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-testid="preview-renderer"]'), null, 'leaving preview unmounts its isolated native view')
})

test('HTML slide preview is labeled as supplementary and loads bounded artifact assets', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: string[] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_method: string, { path }: { path: string }) => {
      requested.push(path)
      if (path.endsWith('index.html')) return { kind: 'html', content: '<img src="assets/photo.png"><button>Next</button>' }
      return { kind: 'image', imageUrl: 'data:image/png;base64,AA==' }
    } }) },
    '@/features/workspace/HtmlPreview': { HtmlPreview: ({ content }: { content: string }) => React.createElement('div', { 'data-testid': 'html-preview' }, content) },
  })
  const { DesignArtifactPreview } = loader.load(loader.source('pages/DesignArtifactPreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignArtifactPreview, {
    scope, designPath: '.monkeyai/design/1', nodes, deck: true, revision: 1,
  })))
  assert.match(container.textContent ?? '', /HTML 辅助预览，不代表最终 PPTX/)
  assert.match(container.querySelector('[data-testid="html-preview"]')?.textContent ?? '', /data:image\/png;base64,AA==/)
  assert.deepEqual(requested, ['.monkeyai/design/1/artifacts/page/index.html', '.monkeyai/design/1/artifacts/page/assets/photo.png'])
})
