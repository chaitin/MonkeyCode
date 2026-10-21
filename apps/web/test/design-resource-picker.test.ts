/**
 * [INPUT]: 依赖真实设计资源选择器、设计目录替身与隔离 DOM。
 * [OUTPUT]: 验证资源检索、选中元数据与弹层打开和关闭行为。
 * [POS]: 设计配置入口的交互回归；图标库作为渲染边界替换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const iconModules = { '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/design': { designCall: async () => ({ url: 'https://hub.example.com/x.png?token=t', expiresAt: '2030-01-01T00:00:00Z' }) } }

test('creation picker opens a compact dropdown and closes on outside click or Escape', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const requested: Array<Record<string, unknown>> = []
  const load = async (params: Record<string, unknown> = {}) => { requested.push(params); return { styles: [{ ref: { kind: 'style', id: 'minimal', version: 'v1', digest: 'sha256:a' }, name: 'Minimal', description: 'Simple' }], designSystems: [] } }
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string, values: Record<string, unknown> = {}) => key.replace('design.resource.style', 'Design style').replace('design.resource.system', 'Design system').replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '') ) }) } })
  const { DesignResourcePicker, styleContextForPrimary } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  assert.equal(styleContextForPrimary('prototype'), 'prototype')
  assert.equal(styleContextForPrimary('video'), undefined, 'video tasks do not expose design style or design system controls')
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

test('style search matches a type label instead of returning nothing', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const load = async () => ({
    styles: [
      { ref: { kind: 'style', id: 'deck-academic-research', version: 'v1', digest: 'sha256:a' }, name: 'Academic research', description: 'Deck', context: 'deck' },
      { ref: { kind: 'style', id: 'prototype-quiet-saas', version: 'v1', digest: 'sha256:b' }, name: 'Quiet SaaS', description: 'Prototype', context: 'prototype' },
    ],
    designSystems: [],
  })
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'zh-CN' }, t: (key: string, values: Record<string, unknown> = {}) => key.replace('design.resource.style', '设计风格').replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) }) } })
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
})

test('design system picker resolves a saved reference into its selected system metadata', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const systems = [{ ref: { kind: 'design-system', id: 'arc', version: 'release:r1', digest: 'sha256:saved' }, name: 'Arc Browser', description: '', colors: ['#111', '#eee', '#fc0'] }]
  const loader = createSourceLoader({ ...iconModules, './store': { useSessions: (select: (store: { designCatalog: () => Promise<unknown> }) => unknown) => select({ designCatalog: async () => ({ styles: [], designSystems: systems }) }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key === 'design.resource.system' ? 'Design system' : key }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const selected = { ref: { kind: 'design-system', id: 'arc', version: 'saved', digest: 'sha256:saved' }, name: 'arc', description: '' }
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'design-system', selected, onSelect: () => {} })))
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const trigger = container.querySelector<HTMLButtonElement>('.design-resource-trigger')!
  assert.equal(trigger.getAttribute('aria-label'), 'Design system：Arc Browser')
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
  assert.match(document.body.textContent ?? '', /设计系统 · 2/)
  assert.match(document.body.textContent ?? '', /Linear/)
  assert.doesNotMatch(document.body.textContent ?? '', /Academic research/)
  assert.equal(document.body.querySelector('.design-resource-list')?.getAttribute('data-columns'), '2')
  assert.ok((document.body.querySelector('.design-resource-palette')?.children.length ?? 0) >= 2)
})
