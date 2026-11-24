/**
 * [INPUT]: 真实设计入口、目录 hook 与共享浮层，使用隔离的目录、翻译替身与桌面侧栏上下文。
 * [OUTPUT]: 验证目录状态、模板柱面导航与减少动态效果、主操作配色、分类排只铺已开放类型的短名按钮且未开放类型收进「更多」并说明原因，以及页头稳定入口和面板展开反馈。
 * [POS]: UI 一致性行为回归；不请求网络或生成媒体。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

function fixture(loadCatalog: () => Promise<unknown> = async () => ({ templates: [], designSystems: [] })) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const state = { designCatalog: loadCatalog, designCatalogDetail: async () => ({}) }
  const motion = createRequire(new URL('../../../packages/ui/package.json', import.meta.url))('motion/react')
  const motionValues: Array<{ get(): number }> = []
  const loader = createSourceLoader({
    '@/features/sessions/store': { useSessions: (selector: (state: unknown) => unknown) => selector(state) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    'react-i18next': fakeTranslation(),
    '@monkeyai/ui/components/sidebar': { useSidebar: () => ({ open: true, isMobile: false }), SidebarTrigger: () => null },
    'motion/react': { ...motion, useMotionValue: (initial: number) => { const value = motion.useMotionValue(initial); motionValues.push(value); return value }, useReducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches },
    '@/shared/prefs/store': { usePrefs: (selector: (state: { sidebarOpen: boolean }) => unknown) => selector({ sidebarOpen: true }) },
    './SubagentMenu': { SubagentMenu: () => null },
  })
  const components = loader.load(loader.source('features/sessions/DesignTaskPicker.tsx'))
  const { SessionHeader } = loader.load(loader.source('features/sessions/SessionHeader.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return { SessionHeader: SessionHeader as typeof import('../src/features/sessions/SessionHeader.tsx').SessionHeader, DesignExamples: components.DesignExamples as React.ComponentType<Record<string, unknown>>, DesignCategoryPicker: components.DesignCategoryPicker as React.ComponentType<Record<string, unknown>>, useDesignCatalog: components.useDesignCatalog as typeof import('../src/features/sessions/DesignTaskPicker.tsx').useDesignCatalog, container, motionValues, render: async (element: React.ReactNode) => React.act(async () => root.render(element)), close: async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() } }
}

for (const [error, reason] of [['design_unavailable', 'unavailable'], ['capability_unavailable', 'offline']]) test(`catalog retries ${reason} and clears the error after recovery`, async t => {
  let calls = 0
  const f = fixture(async () => {
    calls++
    if (calls === 1) throw new Error(error)
    return { templates: [], designSystems: [], ohMyInspireMcpConnected: true }
  })
  t.after(f.close)
  function Harness() {
    const { catalog, loading, retry } = f.useDesignCatalog('prototype', 'prototype')
    return React.createElement(f.DesignExamples, { value: { designType: 'prototype' }, catalog, loading, onRetry: retry, onChange() {}, onUse() {} })
  }
  await f.render(React.createElement(Harness))
  const alert = f.container.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /design.resourcesUnavailable/)
  assert.ok(alert.textContent!.includes('design.resourceFailure.' + reason))
  assert.equal(alert.getAttribute('data-failure'), reason)
  const retry = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('session.retry'))!
  assert.ok(retry)
  await React.act(async () => retry.click())
  assert.equal(calls, 2)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(f.container.querySelector('[role="status"]')!.textContent, 'design.templatesEmpty')
})

test('设计案例标题右侧的更多打开 OhMyInspire 模板目录', async t => {
  const f = fixture(async () => ({ templates: [], designSystems: [], ohMyInspireMcpConnected: true }))
  t.after(f.close)
  await f.render(React.createElement(f.DesignExamples, {
    value: { designType: 'prototype' }, loading: false,
    catalog: { templates: [], designSystems: [], ohMyInspireMcpConnected: true, resourceSource: 'ohmyinspire' },
    onChange() {}, onUse() {},
  }))
  const more = f.container.querySelector<HTMLAnchorElement>('.design-examples > header .design-examples-more')!
  assert.equal(more.textContent, 'design.moreTemplates')
  assert.equal(more.href, 'https://design-prompt.app.baizhi.cloud/catalog/templates')
  assert.equal(more.target, '_blank')
  assert.equal(f.container.querySelector('.design-resource-mode, .design-example-nav'), null)
})

test('example navigation rolls the cylinder immediately under reduced motion', async t => {
  const f = fixture()
  t.after(f.close)
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  await f.render(React.createElement(f.DesignExamples, {
    value: { designType: 'prototype' }, loading: false,
    catalog: { templates: [{ name: 'Example', ref: { id: 'one' } }, { name: 'Next', ref: { id: 'two' } }] }, onChange() {}, onUse() {},
  }))
  const stage = f.container.querySelector<HTMLElement>('.design-example-cylinder')!
  assert.equal(stage.getAttribute('aria-roledescription'), 'carousel')
  assert.equal(stage.getAttribute('aria-describedby'), 'design-example-carousel-hint')
  assert.equal(f.motionValues[0].get(), 0)
  await React.act(async () => stage.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(f.motionValues[0].get(), 1, 'reduced motion updates the roll synchronously, without a spring')
  await React.act(async () => stage.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
  assert.equal(f.motionValues[0].get(), 0, 'keyboard navigation returns directly to the first card')
  assert.equal(f.container.querySelector('.design-example-rail'), null)
  assert.equal(stage.querySelector('.design-example-more'), null)
})

test('cloud image devices offer only poster, logo and image and missing devices have no retry action', async t => {
  const f = fixture()
  t.after(f.close)
  await f.render(React.createElement(f.DesignCategoryPicker, { imagesOnly: true, onPrimaryChange() {} }))
  const categories = f.container.querySelectorAll('button[aria-pressed]')
  assert.deepEqual(Array.from(categories, button => button.textContent), ['poster', 'logo', 'image'].map(type => 'design.categoryShort.' + type))
  await f.render(React.createElement(f.DesignExamples, {
    value: { designType: 'image' }, loading: false,
    catalog: { templates: [], designSystems: [], error: 'remote_host_unsupported' },
    onChange() {}, onUse() {}, onRetry() {},
  }))
  assert.equal(f.container.querySelector('[role=alert]')?.getAttribute('data-failure'), 'device')
  assert.equal(f.container.querySelector('.design-examples-retry'), null)
  assert.doesNotMatch(f.container.textContent!, /remote_host_unsupported/)
})

test('the category row shows released types by short name; unreleased ones live under More and explain why', async t => {
  const f = fixture()
  t.after(f.close)
  const chosen: string[] = []
  await f.render(React.createElement(f.DesignCategoryPicker, { onPrimaryChange: (primary: string) => chosen.push(primary) }))
  const row = f.container.querySelector<HTMLElement>('.design-category-row')!
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')]
  assert.equal(buttons.filter(button => button.disabled).length, 0, '分类排里不再铺未开放的入口')
  const categories = buttons.filter(button => button.hasAttribute('aria-pressed'))
  const primaries = ['poster', 'logo', 'image', 'prototype', 'pptx', 'video']
  assert.deepEqual(categories.map(button => button.textContent), primaries.map(primary => `design.categoryShort.${primary}`), '按钮用短名')
  assert.deepEqual(categories.map(button => button.getAttribute('aria-label')), ['design.posterDesign', 'design.logoDesign', 'design.imageGeneration', 'design.prototypeDesign', 'design.pptxDesign', 'design.videoGeneration'], '读屏和悬停仍是全称')
  assert.ok(categories.every(button => button.title === button.getAttribute('aria-label')))
  await React.act(async () => categories[3].click())
  assert.deepEqual(chosen, ['prototype'])
  const more = row.querySelector<HTMLButtonElement>('.design-category-more')!
  assert.equal(more.getAttribute('aria-label'), 'design.moreCategories')
  await React.act(async () => more.click())
  const items = [...document.querySelectorAll<HTMLElement>('.design-category-menu [data-slot="dropdown-menu-item"]')]
  assert.equal(items.length, 5)
  assert.ok(items.some(item => item.textContent!.includes('design.viralRecreation')))
  assert.ok(items.every(item => item.hasAttribute('data-disabled') && item.title === 'design.comingSoon'), '未开放的类型不能选，并说明原因')
  assert.equal(document.querySelector('.design-category-menu [data-slot="dropdown-menu-label"]')?.textContent, 'design.comingSoon')
})

test('session header actions remain visible and reflect switching and collapsing the current panel', async t => {
  const f = fixture()
  t.after(f.close)
  const session = { id: 'preview', title: '生成一段视频并检查会话页头', cwd: '/preview', isDefaultWorkspace: true, status: 'interrupted' as const, ask: null, question: null, files: [], tasks: [] }
  function Harness() {
    const [panel, setPanel] = React.useState<'browser' | 'workspace' | null>(null)
    return React.createElement(f.SessionHeader, { session, sidebarTrigger: false,
      browser: { visible: panel === 'browser', toggle: () => setPanel(value => value === 'browser' ? null : 'browser') },
      workspace: { visible: panel === 'workspace', toggle: () => setPanel(value => value === 'workspace' ? null : 'workspace') },
    })
  }
  await f.render(React.createElement(Harness))
  const browser = f.container.querySelector<HTMLButtonElement>('[aria-label="workspace.browser.open"]')!
  const workspace = f.container.querySelector<HTMLButtonElement>('[aria-label="workspace.open"]')!
  assert.ok(browser && workspace)
  assert.match(browser.className, /text-sm/)
  assert.match(browser.className, /h-8/)
  assert.equal(browser.getAttribute('aria-expanded'), 'false')
  await React.act(async () => browser.click())
  assert.equal(browser.getAttribute('aria-expanded'), 'true')
  assert.equal(browser.getAttribute('aria-label'), 'workspace.browser.close')
  assert.equal(f.container.querySelectorAll('button').length, 2, '打开面板后入口不消失')
  await React.act(async () => workspace.click())
  assert.equal(browser.getAttribute('aria-expanded'), 'false')
  assert.equal(workspace.getAttribute('aria-expanded'), 'true')
  assert.equal(workspace.getAttribute('aria-label'), 'workspace.close')
  await React.act(async () => workspace.click())
  assert.equal(workspace.getAttribute('aria-expanded'), 'false')
  assert.equal(f.container.querySelector('[role="status"]')?.textContent, 'status.interrupted')
  await f.render(React.createElement(f.SessionHeader, { session, sidebarTrigger: false,
    tools: React.createElement('div', { 'data-workbench-tools': true }, React.createElement('button', { 'aria-label': '画布' }, '画布')),
    browser: { visible: false, toggle() {} }, workspace: { visible: false, toggle() {} },
  }))
  assert.ok(f.container.querySelector('[data-workbench-tools]'))
  assert.equal(f.container.querySelector('[aria-label="workspace.browser.open"]'), null)
  assert.equal(f.container.querySelector('[aria-label="收起对话"]'), null, '对话常驻，没有关闭对话的按钮')
})

test('filled actions pair the accent fill with its readable foreground, not the on-page text color', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  for (const selector of ['.html-element-editor button.is-primary', '.audio-trim-dialog > footer button.is-primary', '.media-project-editor button.is-primary', '.media-project-effect-check', '.media-project-editor .media-project-transition-boundary.is-drop-target']) {
    const start = css.indexOf(`${selector} {`)
    assert.notEqual(start, -1, selector)
    const declarations = css.slice(start, css.indexOf('}', start))
    assert.match(declarations, /background:\s*var\(--primary\)/, selector)
    assert.match(declarations, /color:\s*var\(--primary-foreground\)/, selector)
  }
})
