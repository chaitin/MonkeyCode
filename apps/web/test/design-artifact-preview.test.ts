/**
 * [INPUT]: 依赖设计产物预览、SessionTools、DOM 与宿主替身。
 * [OUTPUT]: 验证产物发布、浏览器预览和关闭重开后的页面状态保留。
 * [POS]: 页面设计预览回归；真实工具组合复用公共工作区，外部读取与原生视图由替身隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import * as icons from '@hugeicons/core-free-icons'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

const scope = { accountId: 'account', sessionId: 'session' }
const nodes = [{ id: 'page', type: 'html', title: '首页', entry: 'artifacts/page/index.html' }]

test('HTML preview defaults to page keyboard input and enables slide keys only explicitly', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const shown: Array<[string, boolean]> = []
  let native: { show(area: object): Promise<void> } | undefined
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/entities/design-canvas/html-artifact': { presentPrototypeMedia: (content: string) => content },
    '@/services/host': { windowTarget: () => null, host: { kind: 'electron', htmlPreview: {
      create: async () => 'monkeyai-preview://page/1.html', revoke: async () => {},
      show: async (url: string, _area: object, pageTurns: boolean) => { shown.push([url, pageTurns]) },
    } } },
    './NativeViewport': { NativeViewport: (props: { show(area: object): Promise<void> }) => { native = props; return React.createElement('div', null) } },
  })
  const { HtmlPreview } = loader.load(loader.source('features/workspace/HtmlPreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  for (const pageTurns of [undefined, true, false]) {
    await React.act(async () => root.render(React.createElement(HtmlPreview, { scope, path: '/snake.html', content: '<canvas></canvas>', pageTurns })))
    assert.ok(native)
    await native.show({ x: 0, y: 0, width: 400, height: 300 })
    assert.deepEqual(shown.at(-1), ['monkeyai-preview://page/1.html', pageTurns === true])
  }
})

test('only a visible deck enables page turns, using its published slide address', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const published = { id: 1, url: 'http://127.0.0.1:1234/files/slide' }
  const seen: Array<{ pageTurnUrl?: string; content?: React.ReactNode }> = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { pageTurnUrl?: string }) => { seen.push(props); return null } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<html></html>' }) }) },
    '@/services/host': { windowTarget: () => null, host: { htmlPreview: { onPageTurn: () => () => {} } } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: () => ({ published: { navigation: published, content: '<html></html>' }, error: null }) },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  for (const [deck, active] of [[false, true], [true, true], [true, false]]) {
    await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
      scope, designPath: '.monkeyai/design/1', nodes, deck, active, navigation: null,
    })))
    assert.equal(seen.at(-1)?.pageTurnUrl, deck ? published.url : undefined)
    assert.equal(Boolean(seen.at(-1)?.content), deck, 'prototypes use native browser navigation; only decks use embedded content')
    const event = new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    await React.act(async () => window.dispatchEvent(event))
    assert.equal(event.defaultPrevented, deck && active, 'inactive decks and prototypes must not consume space')
  }
})

test('browser preview displays full-resolution images through protected file links', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const seen: Array<{ content?: React.ReactNode; contentTitle?: string }> = []
  const requests: Array<{ method: string; path: string }> = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { content?: React.ReactNode; contentTitle?: string }) => { seen.push(props); return React.createElement('div', null, props.content) } },
    '@/services/acp': { connect: async () => ({ request: async (method: string, args: { path: string }) => { requests.push({ method, path: args.path }); return { url: 'http://127.0.0.1/files/original.png' } } }) },
    '@/services/host': { windowTarget: () => null, host: { htmlPreview: {} } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: () => ({ published: null, error: null }) },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
    scope, designPath: '.monkeyai/design/1', nodes: [{ id: 'poster', type: 'image', title: '合成海报', source: 'assets/images/poster.png', preview: 'previews/poster.png' }], focusedNodeId: 'poster', deck: false, active: true, navigation: null,
  })))
  await React.act(async () => {})
  assert.equal(seen.at(-1)?.contentTitle, '合成海报')
  assert.equal(container.querySelector('img')?.getAttribute('src'), 'http://127.0.0.1/files/original.png')
  assert.deepEqual(requests, [{ method: '_monkeyai/workspace/link', path: '.monkeyai/design/1/assets/images/poster.png' }])
  await React.act(async () => { container.querySelector('img')!.dispatchEvent(new window.Event('error')) })
  assert.match(container.textContent ?? '', /无法预览/)
})

test('multiple previewable containers without a target show the default browser page', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const browserProps: Array<{ navigation: unknown; content?: React.ReactNode; sidebar?: React.ReactNode }> = []
  const previewTargets: Array<string | undefined> = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { navigation: unknown; content?: React.ReactNode; sidebar?: React.ReactNode }) => { browserProps.push(props); return null } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<html></html>' }) }) },
    '@/services/host': { windowTarget: () => null, host: { kind: 'browser', htmlPreview: { onPageTurn: () => () => {} } } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: (_scope: unknown, preview: { focusedNodeId?: string }) => { previewTargets.push(preview.focusedNodeId); return { published: null, error: null } } },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const artifacts = [
    { id: 'home', type: 'html', title: '首页', entry: 'home/index.html' },
    { id: 'detail', type: 'html', title: '详情', entry: 'detail/index.html' },
  ]

  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
    scope, designPath: '.monkeyai/design/1', nodes: artifacts, deck: false, active: true, navigation: { id: 1, url: 'http://preview/old' },
  })))

  assert.equal(previewTargets.at(-1), undefined)
  assert.equal(browserProps.at(-1)?.navigation, null)
  assert.equal(browserProps.at(-1)?.content, undefined)
  assert.equal(browserProps.at(-1)?.sidebar, undefined)
})

test('web prototype, PPTX and video tasks are selectable and respect the disabled state', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const choices: Array<{ primary: string; category?: string }> = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children), DialogContent: 'div', DialogDescription: 'div', DialogTitle: 'div' },
    '@/features/sessions/store': { useSessions: () => null },
  })
  const { DesignTaskPicker, DesignCategoryPicker, DesignExamples } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const modes: boolean[] = []
  await React.act(async () => root.render(React.createElement(DesignTaskPicker, { active: false, onChange: (active: boolean) => modes.push(active) })))
  const designMode = [...container.querySelectorAll('button')].find(item => item.textContent === 'design.designTask')!
  await React.act(async () => designMode.click())
  assert.deepEqual(modes, [true], 'entering design mode must not silently select a web prototype')
  await React.act(async () => root.render(React.createElement(DesignTaskPicker, { active: false, designUnavailable: 'Use the execution device for design tasks', onChange: (active: boolean) => modes.push(active) })))
  const unavailable = [...container.querySelectorAll('button')].find(item => item.textContent === 'design.designTask')!
  assert.equal(unavailable.disabled, true)
  assert.equal(unavailable.title, 'Use the execution device for design tasks')
  await React.act(async () => unavailable.click())
  assert.deepEqual(modes, [true])
  const ordinary = [...container.querySelectorAll('button')].find(item => item.textContent === 'design.standardTask')!
  assert.equal(ordinary.disabled, false)
  await React.act(async () => ordinary.click())
  assert.deepEqual(modes, [true, false])
  await React.act(async () => root.render(React.createElement(DesignCategoryPicker, { onPrimaryChange: (primary: string, category?: string) => choices.push({ primary, category }) })))
  const buttons = [...container.querySelectorAll('button')]
  const category = (label: string) => buttons.find(item => item.getAttribute('aria-label') === label)!
  const prototype = category('design.prototypeDesign')
  assert.equal(prototype.disabled, false)
  await React.act(async () => prototype.click())
  assert.equal(choices.at(-1)?.primary, 'prototype')
  const pptx = category('design.pptxDesign')
  assert.equal(pptx.disabled, false)
  await React.act(async () => pptx.click())
  assert.equal(choices.some(choice => choice.primary === 'pptx'), true)
  const video = category('design.videoGeneration')
  assert.equal(video.disabled, false, '视频任务入口应可用')
  await React.act(async () => video.click())
  assert.deepEqual(choices.at(-1), { primary: 'video', category: 'video' }, '视频任务应切换到视频分类')
  assert.equal(buttons.some(item => item.disabled), false, '分类排里不铺未开放入口')
  const more = container.querySelector<HTMLButtonElement>('.design-category-more')!
  assert.equal(buttons.indexOf(more), buttons.length - 1, '「更多」排在可用入口之后')
  await React.act(async () => more.click())
  const upcoming = [...document.querySelectorAll<HTMLElement>('.design-category-menu [data-slot="dropdown-menu-item"]')]
  const audioDesign = upcoming.find(item => item.textContent === 'design.audioDesign')!
  assert.ok(audioDesign.hasAttribute('data-disabled'), '音频设计入口应置灰')
  assert.equal(audioDesign.title, 'design.comingSoon', '不可用入口说明尚未开放')
  assert.equal(upcoming.indexOf(audioDesign), upcoming.findIndex(item => item.textContent === 'design.gameDesign') + 1, '音频设计排在游戏设计之后')
  await React.act(async () => root.render(React.createElement(DesignCategoryPicker, { disabled: true, onPrimaryChange: (primary: string, category?: string) => choices.push({ primary, category }) })))
  const disabledVideo = [...container.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === 'design.videoGeneration')!
  assert.equal(disabledVideo.disabled, true, '视频任务应遵循整体禁用状态')
  const choicesBeforeDisabledClick = [...choices]
  await React.act(async () => disabledVideo.click())
  assert.deepEqual(choices, choicesBeforeDisabledClick)
  for (const designType of ['prototype', 'slide_deck', 'image', 'video']) {
    await React.act(async () => root.render(React.createElement(DesignExamples, {
      value: { designType, templateRef: null }, catalog: { templates: [] }, loading: false, onChange: () => {}, onUse: () => {},
    })))
    assert.equal(container.querySelector('.design-examples')?.getAttribute('data-design-type'), designType)
  }
})

test('selected design type stays on the category button instead of a composer chip', () => {
  const homeSource = readFileSync(new URL('../src/pages/HomePage.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(homeSource, /DesignSelectionChip/)
  assert.doesNotMatch(homeSource, /headerSlot=\{design && designPrimary/)
  assert.match(homeSource, /primary === designPrimary/)
  assert.doesNotMatch(homeSource, /designPrimary !== ['"]video['"]/)
  assert.doesNotMatch(homeSource, /designPrimary !== ['"]logo['"]/)
  assert.doesNotMatch(homeSource, /designPrimary !== ['"]image['"]/)
})

test('选中设计类型后分类按钮留在原位，案例高度按真实留白缩小', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/sessions/store': { useSessions: () => null },
  })
  const { DesignCategoryPicker, designExampleStageLimit } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCategoryPicker, { primary: 'logo', onPrimaryChange() {} })))
  const buttons = [...container.querySelectorAll('button')]
  const logo = buttons.find(item => item.getAttribute('aria-label') === 'design.logoDesign')
  const poster = buttons.find(item => item.getAttribute('aria-label') === 'design.posterDesign')
  assert.ok(logo); assert.ok(poster)
  assert.equal(logo.textContent, 'design.categoryShort.logo', '按钮上用短名')
  assert.equal(logo.getAttribute('aria-pressed'), 'true')
  assert.equal(poster.getAttribute('aria-pressed'), 'false')
  assert.ok(buttons.some(item => item.getAttribute('aria-label') === 'design.imageGeneration'))
  assert.equal(designExampleStageLimit({ pageHeight: 900, taken: 280, header: 40, below: 36, gaps: 34, padding: 208, resourceMargin: 52 }), 250)
  assert.equal(designExampleStageLimit({ pageHeight: 640, taken: 280, header: 40, below: 36, gaps: 34, padding: 152, resourceMargin: 52 }), 96)
})

test('video task loads video templates from the catalog', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: Array<Record<string, unknown>> = []
  const load = async (params: Record<string, unknown>) => {
    requested.push(params)
    return { templates: [], designSystems: [] }
  }
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: 'div', DialogContent: 'div', DialogDescription: 'div', DialogTitle: 'div' },
    '@/features/sessions/store': { useSessions: (selector: (state: unknown) => unknown) => selector({ designCatalog: load }) },
  })
  const { useDesignCatalog } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const Probe = () => {
    const { loading } = useDesignCatalog('video', 'video')
    return React.createElement('span', null, String(loading))
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(Probe)))
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  assert.deepEqual(requested, [{ designType: 'video', mode: 'video', query: '' }])
})

test('prototype, PPTX, and video templates play preview video on hover and autoplay details', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const item = { ref: { id: 'animated', kind: 'template' }, name: '动画网页', description: '', previewUrl: 'https://example.test/poster.png', previewVideoUrl: 'https://example.test/preview.mp4' }
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children), DialogContent: 'div', DialogDescription: 'div', DialogTitle: 'div' },
    '@/features/sessions/store': { useSessions: (selector: (state: unknown) => unknown) => selector({ designCatalogDetail: async () => item }) },
  })
  const { DesignExamples } = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: () => Promise.resolve() })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (designType: string) => React.act(async () => root.render(React.createElement(DesignExamples, {
    value: { designType, templateRef: null }, catalog: { templates: [item] }, loading: false, onChange: () => {}, onUse: () => {},
  })))
  for (const designType of ['prototype', 'slide_deck', 'video']) {
    await render(designType)
    const preview = container.querySelector('.design-example-preview')!
    assert.equal(preview.querySelector('video'), null)
    await React.act(async () => preview.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
    const hoverVideo = preview.querySelector('video')
    assert.equal(hoverVideo?.getAttribute('src'), `${item.previewVideoUrl}?token=t`, `${designType} cards play the catalog preview`)
    assert.equal(hoverVideo?.muted, true)
    assert.equal(hoverVideo?.loop, true)
    await React.act(async () => preview.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })))
    assert.equal(preview.querySelector('video'), null)
  }
  await React.act(async () => (container.querySelector('.design-example-card') as HTMLButtonElement).click())
  const detailVideo = container.querySelector<HTMLVideoElement>('.design-example-detail-media video')!
  assert.equal(detailVideo?.getAttribute('src'), `${item.previewVideoUrl}?token=t`)
  assert.equal(detailVideo?.controls, false)
  assert.equal(detailVideo?.autoplay, true)
  assert.equal(detailVideo?.muted, true)
  assert.equal(detailVideo?.loop, true)
  await React.act(async () => detailVideo.dispatchEvent(new window.Event('error')))
  assert.ok(container.querySelector('.design-example-detail-media img'), 'broken video falls back to poster')
})
test('design preview pauses without remounting so browser tabs survive panel close and reopen', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let mounts = 0
  const focusedTargets: Array<string | undefined> = []
  const loader = createSourceLoader({
    '@/features/browser-control/BrowserControl': { BrowserControlPanel: () => null },
    '@/features/workspace/WorkspacePanel': { WorkspacePanel: () => null },
    '@/services/design': { onDesignNotification: () => () => {} },
    '@/services/host': { windowTarget: () => null, host: { browser: {} } },
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@/features/workspace/useContextPanel': {},
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => null } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => null },
    './DesignBrowserSurface': { DesignBrowserSurface: ({ active, focusedNodeId }: { active: boolean; focusedNodeId?: string }) => {
      focusedTargets.push(focusedNodeId)
      const [mount] = React.useState(() => ++mounts)
      return React.createElement('div', { 'data-testid': 'embedded-browser', 'data-active': String(active), 'data-mount': String(mount) })
    } },
    '@/features/workspace/embedded-browser-lease': { claimEmbeddedBrowser: () => {}, releaseEmbeddedBrowser: () => {} },
  })
  const { SessionTools } = loader.load(loader.source('pages/SessionTools.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = (panels: string[]) => root.render(React.createElement(SessionTools, { design: true,
    sessionId: 'session', scope, navigation: null, panels, onOpenPanel() {}, onReplacePanel() {}, onClosePanel() {}, onReorder() {},
    preview: { designPath: '.monkeyai/design/1', nodes, focusedNodeId: 'page', deck: false },
  }, React.createElement('div', { 'data-testid': 'canvas' })))
  await React.act(async () => render(['canvas', 'browser']))
  const browser = () => container.querySelector('[data-testid="embedded-browser"]')
  assert.equal(browser()?.getAttribute('data-active'), 'true')
  assert.equal(focusedTargets.at(-1), undefined, '通用浏览器入口不猜测画布选区')
  await React.act(async () => render(['canvas']))
  assert.equal(browser()?.getAttribute('data-active'), 'false')
  await React.act(async () => render(['canvas', 'browser']))
  assert.equal(browser()?.getAttribute('data-active'), 'true')
  assert.equal(browser()?.getAttribute('data-mount'), '1')
  assert.equal(mounts, 1)
})

test('image slide browser preview publishes relative assets without inlining them', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: string[] = []
  const published: string[] = []
  let embedded = ''
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/services/acp': { connect: async () => ({ request: async (method: string, { path, content }: { path: string; content?: string }) => {
      if (method === '_monkeyai/workspace/publish') {
        published.push(content!)
        return { url: 'http://127.0.0.1:1234/files/grant/preview' }
      }
      requested.push(path)
      if (path.endsWith('index.html')) return { kind: 'html', content: '<img src="assets/slide.png">' }
      return { kind: 'image', imageUrl: `data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}` }
    } }) },
  })
  const { useCanvasBrowserNavigation } = loader.load(loader.source('pages/CanvasBrowserPreview.tsx'))
  function Preview() {
    const { published: navigation } = useCanvasBrowserNavigation(scope, { designPath: '.monkeyai/design/1', nodes, focusedNodeId: 'page', deck: true }, true)
    embedded = navigation?.content ?? ''
    return React.createElement('span', null, navigation?.navigation.url)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview)))
  assert.deepEqual(requested, ['.monkeyai/design/1/artifacts/page/index.html', '.monkeyai/design/1/artifacts/page/assets/slide.png'])
  assert.equal(published.length, 1)
  assert.match(published[0]!, /src="assets\/slide.png"/)
  assert.doesNotMatch(published[0]!, /data:image\/png/)
  assert.match(published[0]!, /data-monkeyai-fit/)
  assert.match(embedded, /data:image\/png/)
  assert.doesNotMatch(embedded, /data-monkeyai-fit/)
  assert.match(container.textContent ?? '', /127\.0\.0\.1/)
})

test('slide preview and sidebar load oversized artifact images through protected links', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const links: string[] = []
  const published: string[] = []
  const protectedUrl = 'http://127.0.0.1:3210/files/session.signature/assets/large.png'
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { content?: React.ReactNode; sidebar?: React.ReactNode }) => React.createElement('div', null, props.sidebar, props.content) },
    '@/services/host': { windowTarget: () => null, host: { htmlPreview: {} } },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { path: string; content?: string }) => {
      if (method === '_monkeyai/workspace/link') { links.push(params.path); return { url: protectedUrl } }
      if (method === '_monkeyai/workspace/publish') { published.push(params.content!); return { url: 'http://127.0.0.1:3210/files/session.signature/index.html' } }
      return params.path.endsWith('.png') ? { kind: 'unavailable', reason: 'too_large' } : { kind: 'html', content: '<main><img src="assets/large.png"></main>' }
    } }) },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, { scope, designPath: '.monkeyai/design/1', nodes, deck: true, active: true, navigation: null })))
  assert.equal(container.querySelector('[role="alert"]'), null)
  const frames = container.querySelectorAll('iframe')
  assert.equal(frames.length, 2)
  for (const frame of frames) assert.ok(frame.getAttribute('srcdoc')?.includes(protectedUrl))
  assert.ok(frames[0]!.getAttribute('srcdoc')?.includes('http://127.0.0.1:*/files/'), 'thumbnail CSP permits only the protected file endpoint')
  assert.equal(links.length, 2)
  assert.ok(links.every(path => path === '.monkeyai/design/1/artifacts/page/assets/large.png'))
  assert.match(published[0]!, /src="assets\/large\.png"/)
  assert.doesNotMatch(published[0]!, /data:image/)
})

test('prototype publication keeps local assets external when inlining would exceed the page limit', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: string[] = [], published: string[] = []
  const html = '<html><head></head><body><img src="assets/hero.jpg"><div style="background-image:url(assets/hero.jpg)"></div><img src="assets/product.jpg"><a href="../detail/index.html">详情</a></body></html>'
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/services/acp': { connect: async () => ({ request: async (method: string, { path, content }: { path: string; content?: string }) => {
      if (method === '_monkeyai/workspace/publish') {
        published.push(content!)
        if (Buffer.byteLength(content!) > 2 * 1024 * 1024) throw new Error('invalid_html_preview')
        return { url: 'http://127.0.0.1:1234/files/grant/preview' }
      }
      requested.push(path)
      return path.endsWith('.jpg') ? { kind: 'image', imageUrl: `data:image/jpeg;base64,${'A'.repeat(1500 * 1024)}` } : { kind: 'html', content: html }
    } }) },
  })
  const { useCanvasBrowserNavigation } = loader.load(loader.source('pages/CanvasBrowserPreview.tsx'))
  function Preview() {
    const { published: result } = useCanvasBrowserNavigation(scope, { designPath: '.monkeyai/design/1', nodes, focusedNodeId: 'page', deck: false }, true)
    return React.createElement('span', null, result?.navigation.url)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview)))
  assert.match(container.textContent ?? '', /files\/grant\/preview/)
  assert.deepEqual(requested, ['.monkeyai/design/1/artifacts/page/index.html'])
  assert.equal(published.length, 1)
  assert.match(published[0]!, /src="assets\/hero\.jpg"/)
  assert.match(published[0]!, /url\(assets\/hero\.jpg\)/)
  assert.match(published[0]!, /href="\.\.\/detail\/index\.html"/)
  assert.match(published[0]!, /data-monkeyai-responsive-guard/)
  assert.doesNotMatch(published[0]!, /data:image/)
})

test('preview failures are visible and explicit retry republishes the page', async t => {
  for (const stage of ['read', 'publish']) await t.test(stage, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = createRequire(import.meta.url)('react-dom/client')
    let fail = true, attempts = 0
    const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
      '@/features/workspace/BrowserPane': { BrowserPane: (props: { content?: React.ReactNode; navigation: { url: string } | null; onReloadContent(): void }) => React.createElement('div', null,
        props.content ?? React.createElement('span', { 'data-preview-url': true }, props.navigation?.url),
        React.createElement('button', { 'data-reload': true, onClick: props.onReloadContent }, 'reload'),
      ) },
      '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string }) => {
        if (method === `_monkeyai/workspace/${stage}`) {
          attempts++
          if (fail) throw { message: 'Invalid params', data: { reason: 'preview_test_failure' } }
        }
        return method.endsWith('/publish') ? { url: `http://127.0.0.1:1234/files/${params.sessionId}` } : { kind: 'html', content: '<main>preview</main>' }
      } }) },
      '@/services/host': { windowTarget: () => null, host: { htmlPreview: {} } },
      './SlidePageThumb': { SlidePageThumb: () => null },
    })
    const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const props = { scope, designPath: '.monkeyai/design/1', nodes, deck: false, active: true, navigation: null }
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    await React.act(async () => root.render(React.createElement(DesignBrowserSurface, props)))
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /无法预览此页面.*preview_test_failure/)
    assert.equal(attempts, 1, 'a failed publication does not retry automatically')
    fail = false
    await React.act(async () => (container.querySelector('[role="alert"] button') as HTMLButtonElement).click())
    assert.equal(container.querySelector('[role="alert"]'), null)
    assert.equal(container.querySelector('[data-preview-url]')?.textContent, 'http://127.0.0.1:1234/files/session')
    assert.equal(attempts, 2)
    fail = true
    await React.act(async () => (container.querySelector('[data-reload]') as HTMLButtonElement).click())
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /preview_test_failure/)
    assert.equal(container.querySelector('[data-preview-url]'), null, 'an old success must not hide a failed refresh')
    await React.act(async () => root.render(React.createElement(DesignBrowserSurface, { ...props, scope: { ...scope, sessionId: 'other' }, nodes: [] })))
    assert.equal(container.querySelector('[role="alert"]'), null, 'errors never carry into another conversation')
  })
})

test('a late preview failure cannot replace another conversation preview', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let rejectOld: (reason: Error) => void = () => assert.fail('old request was not started')
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string }) => {
      if (params.sessionId === 'old') return new Promise((_resolve, reject) => { rejectOld = reject })
      return method.endsWith('/publish') ? { url: 'http://127.0.0.1:1234/files/current' } : { kind: 'html', content: '<main>current</main>' }
    } }) },
  })
  const { useCanvasBrowserNavigation } = loader.load(loader.source('pages/CanvasBrowserPreview.tsx'))
  function Preview({ sessionId }: { sessionId: string }) {
    const { published, error } = useCanvasBrowserNavigation({ ...scope, sessionId }, { designPath: '.monkeyai/design/1', nodes, deck: false }, true)
    return React.createElement('span', null, error ?? published?.navigation.url)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview, { sessionId: 'old' })))
  await React.act(async () => root.render(React.createElement(Preview, { sessionId: 'current' })))
  await React.act(async () => rejectOld(new Error('stale_failure')))
  assert.equal(container.textContent, 'http://127.0.0.1:1234/files/current')
})

test('published browser previews add a responsive guard and never carry across conversations', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const published: string[] = []
  let activeSession = 'first'
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string; content?: string }) => {
      activeSession = params.sessionId
      if (method.endsWith('/publish')) {
        published.push(params.content ?? '')
        return { url: `http://preview/${activeSession}` }
      }
      return { kind: 'html', content: '<html><head></head><body><main>session preview</main></body></html>' }
    } }) },
  })
  const { useCanvasBrowserNavigation } = loader.load(loader.source('pages/CanvasBrowserPreview.tsx'))
  function Preview({ sessionId, hasPage }: { sessionId: string; hasPage: boolean }) {
    const { published: navigation } = useCanvasBrowserNavigation({ accountId: 'account', sessionId }, { designPath: '.monkeyai/design/1', nodes: hasPage ? nodes : [], focusedNodeId: 'page', deck: false }, true)
    return React.createElement('span', null, navigation?.navigation.url)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview, { sessionId: 'first', hasPage: true })))
  assert.equal(container.textContent, 'http://preview/first')
  assert.match(published[0]!, /name="viewport"/)
  assert.match(published[0]!, /data-monkeyai-responsive-guard/)
  assert.match(published[0]!, /window\.innerWidth/)
  await React.act(async () => root.render(React.createElement(Preview, { sessionId: 'second', hasPage: false })))
  assert.equal(container.textContent, '')
})

test('prototype page selection uses fresh browser navigation and preserves authored site links', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const pages = [
    { id: 'home', type: 'html', title: '首页', entry: 'artifacts/home/index.html' },
    { id: 'detail', type: 'html', title: '商品详情', entry: 'artifacts/detail/index.html' },
  ]
  const published: string[] = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { path: string; content?: string }) => {
      if (method.endsWith('/publish')) {
        published.push(params.content ?? '')
        return { url: `http://preview/${params.path}` }
      }
      return { kind: 'html', content: '<nav><a href="../detail/index.html">商品详情</a></nav>' }
    } }) },
  })
  const { useCanvasBrowserNavigation } = loader.load(loader.source('pages/CanvasBrowserPreview.tsx'))
  function Preview({ focusedNodeId }: { focusedNodeId: string }) {
    const { published: result } = useCanvasBrowserNavigation(scope, { designPath: '.monkeyai/design/1', nodes: pages, focusedNodeId, deck: false }, true)
    return React.createElement('span', null, result ? `${result.navigation.id}:${result.navigation.url}` : '')
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview, { focusedNodeId: 'home' })))
  assert.match(container.textContent ?? '', /^1:http:\/\/preview\//)
  assert.match(published[0]!, /href="\.\.\/detail\/index\.html"/)
  assert.doesNotMatch(published[0]!, /monkeyai:prototype:navigate|data-canvas-target/)
  await React.act(async () => root.render(React.createElement(Preview, { focusedNodeId: 'detail' })))
  assert.match(container.textContent ?? '', /^2:http:\/\/preview\//)
})

test('deck preview follows the slide footer, not a misleading title number', async () => {
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,})
  const { deckSlideOrder, slideFooterPage } = loader.load(loader.source('pages/deck-slide-order.ts'))
  assert.equal(slideFooterPage('<h1>01 Cover</h1><span>09</span> / <span>11</span>').page, 9)
  assert.equal(slideFooterPage('<h1>COMPLIANCE, ENFORCED</h1>'), undefined)
  const { slideMarker } = loader.load(loader.source('pages/deck-slide-order.ts'))
  assert.equal(slideMarker('<section data-label="01 Cover"><h1>Compliance, enforced.</h1></section>').page, 1)
  const { assignSlidePages } = loader.load(loader.source('pages/deck-slide-order.ts'))
  const pages = assignSlidePages(['cover', 'second', 'last'], { cover: undefined, second: { page: 2, total: 11 }, last: { page: 11, total: 11 } })
  assert.equal(pages.cover, 1)
  assert.equal(pages.second, 2)
  assert.equal(pages.last, 11)
  const placed = [
    { id: 'right', title: '结尾', x: 1200, y: 0, width: 400, height: 225, zIndex: 0 },
    { id: 'left', title: '开头', x: 0, y: 0, width: 400, height: 225, zIndex: 1 },
    { id: 'below', title: '下一行', x: 0, y: 400, width: 400, height: 225, zIndex: 2 },
  ]
  assert.deepEqual(deckSlideOrder(placed).map((node: { id: string }) => node.id), ['left', 'right', 'below'])
  assert.deepEqual(deckSlideOrder([
    { id: 'later', slideIndex: 2, x: 0, y: 0, width: 1, height: 1, zIndex: 0 },
    { id: 'cover', slideIndex: 1, x: 900, y: 0, width: 1, height: 1, zIndex: 1 },
  ]).map((node: { id: string }) => node.id), ['cover', 'later'])
})

test('HTML slide preview identifies editable PPTX source and loads bounded artifact assets', async t => {
  const locale = await initTestI18n('zh-CN', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: string[] = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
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
  assert.match(container.textContent ?? '', /可编辑 PPTX 的 HTML 源页面/)
  assert.equal(container.querySelectorAll('.design-artifact-preview-pages button').length, nodes.length)
  assert.equal(container.querySelector('.design-artifact-preview-pages button')?.textContent, `1${nodes[0]?.title}`)
  const preview = container.querySelector('[data-testid="html-preview"]')?.textContent ?? ''
  assert.match(preview, /data:image\/png;base64,AA==/)
  assert.match(preview, /data-monkeyai-fit/)
  assert.match(preview, /window.innerWidth/)
  assert.deepEqual(requested.filter(path => path.endsWith('index.html')), ['.monkeyai/design/1/artifacts/page/index.html', '.monkeyai/design/1/artifacts/page/index.html'])
  assert.deepEqual(requested.filter(path => path.endsWith('photo.png')), ['.monkeyai/design/1/artifacts/page/assets/photo.png', '.monkeyai/design/1/artifacts/page/assets/photo.png'])
  assert.equal(container.querySelector('.design-artifact-preview-pages iframe')?.getAttribute('srcdoc')?.includes('data:image/png;base64,AA=='), true)
  const loaded = requested.slice()
  const frame = container.querySelector('[data-testid="html-preview"]')
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(container.querySelector('ol')?.getAttribute('aria-label'), 'قائمة الشرائح')
  assert.equal(container.querySelector('.design-artifact-preview-page-card small')?.textContent, nodes[0]?.title)
  assert.equal(container.querySelector('[data-testid="html-preview"]'), frame)
  assert.equal(frame?.textContent, preview)
  assert.deepEqual(requested, loaded)
  await React.act(async () => { await locale.changeLanguage('zh-CN') })

})

test('slide list appears only when a deck has pages', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const seen: Array<{ navigation: { url: string } | null; sidebar?: React.ReactNode }> = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { navigation: { url: string } | null; sidebar?: React.ReactNode }) => {
      seen.push({ navigation: props.navigation, sidebar: props.sidebar })
      return React.createElement('div', null, props.sidebar)
    } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<html></html>' }) }) },
    '@/services/host': { windowTarget: () => null, host: { htmlPreview: { onPageTurn: () => () => {} } } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: () => ({ published: null, error: null }) },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const research = { id: 4, url: 'https://www.baidu.com/' }
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
    scope, designPath: '.monkeyai/design/1', nodes, deck: true, active: true, navigation: research, onShowCanvas: () => {},
  })))
  assert.equal(seen.at(-1)?.navigation?.url, research.url)
  assert.equal(container.querySelector('[aria-label="幻灯片列表"]')?.textContent?.includes('首页'), true)
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
    scope, designPath: '.monkeyai/design/1', nodes: [], deck: true, active: true, navigation: research, onShowCanvas: () => {},
  })))
  assert.equal(seen.at(-1)?.sidebar, undefined)
  assert.equal(container.querySelector('[aria-label="幻灯片列表"]'), null)
})

test('slide preview keeps the previous frame until the next frame has loaded', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const slides = [
    { id: 'cover', type: 'html', title: '封面', entry: 'cover.html', slideIndex: 1, width: 1920, height: 1080 },
    { id: 'agenda', type: 'html', title: '目录', entry: 'agenda.html', slideIndex: 2, width: 1920, height: 1080 },
  ]
  let readyId = 'cover'
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: ({ sidebar, content }: { sidebar?: React.ReactNode; content?: React.ReactNode }) => React.createElement('div', null, sidebar, content) },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<html></html>' }) }) },
    '@/services/host': { windowTarget: () => null, host: { kind: 'browser', htmlPreview: { onPageTurn: () => () => {} } } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: (_scope: unknown, preview: { focusedNodeId?: string }) => ({ published: preview.focusedNodeId === readyId ? {
      key: readyId,
      content: `<main>${readyId}</main>`,
      navigation: { id: readyId === 'cover' ? 1 : 2, url: `http://localhost/${readyId}` },
    } : null, error: null }) },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const props = { scope, designPath: '.monkeyai/design/1', nodes: slides, focusedNodeId: 'cover', deck: true, active: true, navigation: null }
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, props)))
  assert.equal(container.querySelectorAll('iframe').length, 1)
  assert.match(container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /cover/)

  await React.act(async () => (container.querySelectorAll('.design-artifact-preview-pages button')[1] as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('iframe').length, 1, 'the current slide remains while publication is pending')
  assert.match(container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /cover/)

  readyId = 'agenda'
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, props)))
  const loadingFrame = [...container.querySelectorAll('iframe')].find(frame => frame.title === '正在加载幻灯片')
  if (loadingFrame) {
    assert.match(loadingFrame.getAttribute('srcdoc') ?? '', /agenda/)
    assert.match(container.querySelector('iframe[title="幻灯片预览"]')?.getAttribute('srcdoc') ?? '', /cover/)
    await React.act(async () => loadingFrame.dispatchEvent(new window.Event('load')))
  }
  assert.equal(container.querySelectorAll('iframe').length, 1)
  assert.match(container.querySelector('iframe')?.getAttribute('srcdoc') ?? '', /agenda/)
})

test('same-slide edits and manual refresh show the newly published version, not an old frame with a new label', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let html = '<main>original</main>'
  let release: (() => void) | undefined
  let gate: Promise<void> | undefined
  let publicationCount = 0
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { content?: React.ReactNode; onReloadContent(): void }) => React.createElement('div', null, props.content, React.createElement('button', { 'data-reload': true, onClick: props.onReloadContent }, 'reload')) },
    '@/services/host': { windowTarget: () => null, host: { htmlPreview: {} } },
    './SlidePageThumb': { SlidePageThumb: () => null },
    '@/services/acp': { connect: async () => ({ request: async (method: string) => {
      if (method === '_monkeyai/workspace/publish') {
        await gate
        publicationCount++
        return { url: `http://127.0.0.1:3210/files/grant/slide?v=${publicationCount}` }
      }
      return { kind: 'html', content: html }
    } }) },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const props = { scope, designPath: '.monkeyai/design/1', nodes, deck: true, active: true, navigation: null }
  const currentContent = () => container.querySelector('iframe[title="幻灯片预览"]')?.getAttribute('srcdoc')
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, { ...props, revision: 1 })))
  assert.match(currentContent() ?? '', /original/)
  for (const trigger of ['revision', 'refresh']) {
    const previous = currentContent()
    html = `<main>updated-${trigger}</main>`
    gate = new Promise<void>(resolve => { release = resolve })
    await React.act(async () => {
      if (trigger === 'revision') root.render(React.createElement(DesignBrowserSurface, { ...props, revision: 2 }))
      else (container.querySelector('[data-reload]') as HTMLButtonElement).click()
    })
    assert.equal(currentContent(), previous, 'keep the last successful frame while publishing')
    await React.act(async () => release!())
    const pending = container.querySelector('iframe[title="正在加载幻灯片"]')
    if (pending) {
      assert.match(pending.getAttribute('srcdoc') ?? '', new RegExp(`updated-${trigger}`))
      assert.equal(currentContent(), previous, 'retain the old frame until the new document loads')
      await React.act(async () => pending.dispatchEvent(new window.Event('load')))
    }
    assert.match(currentContent() ?? '', new RegExp(`updated-${trigger}`))
    assert.equal(container.querySelectorAll('iframe').length, 1)
  }
  assert.equal(publicationCount, 3)
})

test('slide preview keeps turning after the first arrow', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const slides = [
    { id: 'cover', type: 'html', title: '封面', entry: 'artifacts/cover/index.html', slideIndex: 1, x: 0, y: 0, width: 1, height: 1, zIndex: 0 },
    { id: 'agenda', type: 'html', title: '目录', entry: 'artifacts/agenda/index.html', slideIndex: 2, x: 0, y: 0, width: 1, height: 1, zIndex: 0 },
    { id: 'close', type: 'html', title: '结尾', entry: 'artifacts/close/index.html', slideIndex: 3, x: 0, y: 0, width: 1, height: 1, zIndex: 0 },
  ]
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons,
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}), onDesignNotification: () => () => {} },
    '@/features/workspace/BrowserPane': { BrowserPane: (props: { sidebar?: React.ReactNode; content?: React.ReactNode }) => React.createElement('div', null, props.sidebar, props.content) },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<html></html>' }) }) },
    '@/services/host': { windowTarget: () => null, host: { kind: 'browser', htmlPreview: { onPageTurn: () => () => {} } } },
    './CanvasBrowserPreview': { useCanvasBrowserNavigation: () => ({ published: { content: '<html><body>slide</body></html>', navigation: { id: 1, url: 'http://localhost/slide' } }, error: null }) },
    './SlidePageThumb': { SlidePageThumb: () => null },
  })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignBrowserSurface, {
    scope, designPath: '.monkeyai/design/1', nodes: slides, focusedNodeId: 'cover', deck: true, active: true, navigation: null, onShowCanvas: () => {},
  })))
  const current = () => container.querySelector('[aria-current="true"]')?.textContent
  assert.equal(container.querySelector('iframe')?.getAttribute('sandbox'), 'allow-scripts')
  assert.match(current() ?? '', /封面/)
  for (const [key, title] of [['ArrowRight', '目录'], ['ArrowDown', '结尾']]) {
    await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })))
    assert.match(current() ?? '', new RegExp(title))
  }
})
