import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('creation picker opens a compact dropdown and closes on outside click or Escape', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const load = async () => ({ styles: [{ ref: { kind: 'style', id: 'minimal', version: 'v1', digest: 'sha256:a' }, name: 'Minimal', description: 'Simple' }], designSystems: [] })
  const loader = createSourceLoader({ './store': { useSessions: (select: (store: { designCatalog: typeof load }) => unknown) => select({ designCatalog: load }) }, 'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string, values: Record<string, unknown> = {}) => key.replace('design.resource.style', 'Design style').replace('design.resource.system', 'Design system').replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '') ) }) } })
  const { DesignResourcePicker } = loader.load(loader.source('features/sessions/DesignResourcePicker.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignResourcePicker, { resource: 'style', compact: true, onSelect: () => {} })))
  const trigger = container.querySelector<HTMLButtonElement>('.design-resource-trigger')!
  assert.equal(container.querySelector('[data-compact]') !== null, true)
  await React.act(async () => trigger.click())
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const outside = document.createElement('div')
  document.body.append(outside)
  await React.act(async () => outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  await React.act(async () => trigger.click())
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  outside.remove()
})
