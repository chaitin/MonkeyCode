/**
 * [INPUT]: 依赖真实设计资源选择器、设计目录替身与隔离 DOM。
 * [OUTPUT]: 验证资源检索、云端详情空字段从 ZIP 元数据经真实资源适配后绘制色板和分类、选中元数据与弹层开关、窄栏已选预览保持可见且两侧各留 5px，以及禁用入口统一变淡且恢复后可打开；未定类型不过滤风格，视频映射到视频风格。
 * 选中项使用资源专属句子及当前语言的标点。
 * [POS]: 设计配置入口的交互回归；图标库作为渲染边界替换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createResourceClient } from '../../design-provider/src/catalog/resource-client.ts'
import { storedZip } from '../../design-provider/test/resource-fixtures.ts'
import { designCatalogSource, loadDesignCatalog } from '../../design-provider/src/catalog/catalog.ts'

const iconModules = { '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/design': { designCall: async () => ({ url: 'https://hub.example.com/x.png?token=t', expiresAt: '2030-01-01T00:00:00Z' }) } }

test('creation picker opens a compact dropdown and closes on outside click or Escape', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: Array<Record<string, unknown>> = []
  const load = async (params: Record<string, unknown> = {}) => { requested.push(params); return { styles: [{ ref: { kind: 'style', id: 'minimal', version: 'v1', digest: 'sha256:a' }, name: 'Minimal', description: 'Simple' }], designSystems: [] } }
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string, values: Record<string, unknown> = {}) => key.replace('design.resource.style', 'Design style').replace('design.resource.system', 'Design system').replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '') ) }) } })
  const { DesignResourcePicker, styleContextForPrimary } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  assert.equal(styleContextForPrimary('prototype'), 'prototype')
  assert.equal(styleContextForPrimary(undefined), undefined, 'untyped design tasks show all styles')
  assert.equal(styleContextForPrimary('poster'), 'image')
  assert.equal(styleContextForPrimary('pptx'), 'deck')
  assert.equal(styleContextForPrimary('video'), 'video')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'style', compact: true, onSelect: () => {} })))
  const trigger = container.querySelector<HTMLButtonElement>('.design-resource-trigger')!
  assert.equal(container.querySelector('[data-compact]') !== null, true)
  await React.act(async () => trigger.click())
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(document.body.querySelector('.design-resource-list')?.getAttribute('data-columns'), '2')
  assert.deepEqual(requested.map(item => item.context), ['deck', 'document', 'image', 'prototype', 'video'])
  const outside = document.createElement('div')
  document.body.append(outside)
  await React.act(async () => outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  await React.act(async () => trigger.click())
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  outside.remove()
})

test('disabled design resource triggers use the same faded appearance without hover highlighting', () => {
  const css = readFileSync(new URL('../src/features/sessions/design-resource-picker.css', import.meta.url), 'utf8')
  assert.match(css, /\.design-resource-trigger:disabled\s*\{\s*opacity:\s*0\.5;\s*cursor:\s*default;/)
  assert.doesNotMatch(css, /\.design-resource-trigger:hover/)
  assert.doesNotMatch(css, /\.design-resource-trigger\[aria-expanded=true\]\{background/)
})

test('narrow resource triggers keep selected thumbnails and palettes instead of replacing them with icons', () => {
  const require = createRequire(import.meta.url)
  const { JSDOM } = require('jsdom')
  const postcss = require('postcss')
  const css = postcss.parse(readFileSync(new URL('../src/features/sessions/design-resource-picker.css', import.meta.url), 'utf8'))
  // jsdom 没有容器布局；将窄栏条件中的真实规则展开，验证命中后的可见性。
  css.walkAtRules('container', (rule: any) => {
    assert.equal(rule.params, 'composer (max-width: 760px)')
    rule.replaceWith(...rule.nodes)
  })
  for (const preview of ['<img class="design-resource-selected-preview" />', '<span class="design-resource-selected-colors"><i></i><i></i></span>']) {
    for (const selected of [false, true]) {
      const dom = new JSDOM(`<style>${css.toString()}</style><div class="composer-tools"><div class="design-resource-picker" data-compact ${selected ? 'data-selected' : ''}><button class="design-resource-trigger"><span class="design-resource-compact-icon"></span><span class="design-resource-summary">${selected ? preview : 'Design resource'}</span><span class="design-resource-chevron"></span></button></div></div>`)
      try {
        const computed = (selector: string) => dom.window.getComputedStyle(dom.window.document.querySelector(selector))
        assert.equal(computed('.design-resource-summary').display, selected ? 'inline-flex' : 'none')
        assert.equal(computed('.design-resource-compact-icon').display, selected ? 'none' : 'block')
        assert.equal(computed('.design-resource-chevron').display, 'none')
        assert.equal(computed('.design-resource-trigger').paddingLeft, selected ? '5px' : '0px')
        assert.equal(computed('.design-resource-trigger').paddingRight, selected ? '5px' : '0px')
        if (selected) assert.notEqual(computed('.design-resource-trigger').width, '24px', '已选色板不能被固定图标宽度裁切')
      } finally { dom.window.close() }
    }
  }
})

test('style and system triggers stay disabled in both layouts and reopen when unlocked', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const load = async () => ({ styles: [], designSystems: [] })
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })

  for (const resource of ['style', 'design-system'] as const) {
    for (const compact of [true, false]) {
      const props = { resource, compact, onSelect: () => {} }
      await React.act(async () => root.render(React.createElement(DesignResourcePicker, { ...props, disabled: true })))
      const trigger = container.querySelector<HTMLButtonElement>('.design-resource-trigger')!
      assert.equal(trigger.disabled, true)
      await React.act(async () => trigger.click())
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      assert.equal(document.body.querySelector('.design-resource-panel'), null)

      await React.act(async () => root.render(React.createElement(DesignResourcePicker, { ...props, disabled: false })))
      assert.equal(trigger.disabled, false)
      await React.act(async () => trigger.click())
      assert.equal(trigger.getAttribute('aria-expanded'), 'true')
      await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    }
  }
})

test('style search matches a type label instead of returning nothing', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const locale = await initTestI18n('zh-CN', 'ja-JP')
  const load = async () => ({
    styles: [
      { ref: { kind: 'style', id: 'deck-academic-research', version: 'v1', digest: 'sha256:a' }, name: 'Academic research', description: 'Deck', context: 'deck', localizedTitle: { ja: '研究発表', fr: 'Recherche universitaire' }, localizedDescription: { 'ja-JP': '研究結果を伝えるスライド' } },
      { ref: { kind: 'style', id: 'prototype-quiet-saas', version: 'v1', digest: 'sha256:b' }, name: 'Quiet SaaS', description: 'Prototype', context: 'prototype' },
    ],
    designSystems: [],
  })
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'style', context: 'prototype', onSelect: () => {} })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('.design-resource-trigger')!.click())
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  assert.equal(document.body.querySelectorAll('.design-resource-item').length, 1)
  const input = document.body.querySelector('input')!
  await React.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '演示文稿')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(document.body.querySelectorAll('.design-resource-item').length, 1)
  assert.match(document.body.textContent ?? '', /学术研究/)
  await React.act(async () => { await locale.changeLanguage('ja-JP') })
  assert.equal(document.body.querySelector('.design-resource-item strong')?.textContent, '研究発表')
  assert.equal(document.body.querySelector('.design-resource-item small')?.textContent, '研究結果を伝えるスライド')
  assert.ok([...document.body.querySelectorAll('.design-resource-types button')].some(button => button.textContent === 'プレゼンテーション'))
  const search = async (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await search('プレゼンテーション')
  assert.equal(document.body.querySelectorAll('.design-resource-item').length, 1)
  assert.equal(document.body.querySelector('.design-resource-item strong')?.textContent, '研究発表')
  await React.act(async () => (Array.from(document.body.querySelectorAll<HTMLButtonElement>('.design-resource-types button')).find(button => button.textContent === 'すべて'))!.click())
  await search('Recherche universitaire')
  assert.equal(document.body.querySelector('.design-resource-item strong')?.textContent, '研究発表')

})

test('design system picker resolves a saved reference into its selected system metadata', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const systems = [{ ref: { kind: 'design-system', id: 'arc', version: 'release:r1', digest: 'sha256:saved' }, name: 'Arc Browser', description: '', colors: ['#111', '#eee', '#fc0'] }]
  await initTestI18n('en-US')
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: () => Promise<unknown> }) => unknown) => select({ designCatalog: async () => ({ styles: [], designSystems: systems }) }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const selected = { ref: { kind: 'design-system', id: 'arc', version: 'saved', digest: 'sha256:saved' }, name: 'arc', description: '' }
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'design-system', selected, onSelect: () => {} })))
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const trigger = container.querySelector<HTMLButtonElement>('.design-resource-trigger')!
  assert.equal(trigger.getAttribute('aria-label'), 'Design system: Arc Browser')
  assert.ok((trigger.querySelector('.design-resource-selected-colors')?.children.length ?? 0) >= 2)
})

test('design system picker lists remote systems, not visual styles', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const systems = [
    { ref: { kind: 'design-system', id: 'linear-app', version: 'release:r1', digest: 'sha256:a' }, name: 'Linear', description: '', category: 'product', colors: ['#000', '#fff'] },
    { ref: { kind: 'design-system', id: 'apple', version: 'release:r1', digest: 'sha256:b' }, name: 'Apple', description: '', category: 'brand', colors: ['#111', '#eee'] },
  ]
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: () => Promise<unknown> }) => unknown) => select({ designCatalog: async () => ({ styles: [], designSystems: systems }) }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'zh-CN' }, t: (key: string) => key === 'design.resource.system' ? '设计系统' : key }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'design-system', onSelect: () => {} })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('.design-resource-trigger')!.click())
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 80)) })
  assert.equal(document.body.querySelectorAll('.design-resource-item').length, 2)
  assert.match(document.body.textContent ?? '', /Linear/)
  assert.match(document.body.textContent ?? '', /Apple/)
  assert.doesNotMatch(document.body.textContent ?? '', /Academic research/)
  assert.equal(document.body.querySelector('.design-resource-list')?.getAttribute('data-columns'), '2')
  assert.ok((document.body.querySelector('.design-resource-palette')?.children.length ?? 0) >= 2)
})

test('cloud compact system summaries render actual palette colors and category through the real catalog adapter', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const summary = { id: 'airbnb', name: 'Airbnb', content_digest: `sha256:${'b'.repeat(64)}` }
  const response = (data: unknown) => new Response(JSON.stringify({ code: 0, data }), { headers: { 'content-type': 'application/json' } })
  const client = createResourceClient({
    config: async () => { throw new Error('cloud catalog must not need server config') },
    token: async () => ({ token: 'test-only', expires_at: '2030-01-01T00:00:00Z' }),
    monkeyAI: async () => { throw new Error('unexpected server request') },
    remote: async url => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/snapshot')) return response({ publisher_id: 'pub-1', revision: 'a'.repeat(64), schema_version: 1, digest_schema: 'design-content-v1' })
      if (parsed.pathname.endsWith('.zip')) return new Response(new Uint8Array(storedZip({ 'design-system-airbnb/metadata.json': JSON.stringify({ category: 'E-Commerce & Retail', colors: ['#ffffff', '#222222'] }) })), { headers: { 'content-type': 'application/zip' } })
      if (parsed.pathname.endsWith('/airbnb')) return response({ ...summary, category: '', colors: null, metadata: { file_roles: { 'design-system-airbnb/metadata.json': 'source' } }, download_url: new URL('../packages/airbnb.zip', parsed).href })
      return response({ items: parsed.searchParams.get('page') === '1' ? [summary] : [] })
    },
  })
  const source = designCatalogSource(client, 'respub')
  const load = () => loadDesignCatalog(source, [], { resource: 'design-system' })
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key === 'design.resource.system' ? 'Design system' : key }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'design-system', onSelect: () => {} })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('.design-resource-trigger')!.click())
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const card = document.body.querySelector('.design-resource-item')!
  assert.equal(card.querySelector('strong')?.textContent, 'Airbnb')
  assert.equal(card.querySelector('small')?.textContent, 'E-Commerce & Retail')
  const colors = card.querySelectorAll<HTMLElement>('.design-resource-palette i')
  assert.equal(colors.length, 2)
  assert.equal(colors[0]?.style.backgroundColor, 'rgb(255, 255, 255)')
  assert.equal(colors[1]?.style.backgroundColor, 'rgb(34, 34, 34)')
})
