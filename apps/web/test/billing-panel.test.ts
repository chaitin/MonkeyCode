import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { StoreApi, UseBoundStore } from 'zustand'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import type { BillingState } from '../src/features/billing/store.ts'
import type { BillingOverview } from '@monkeyai/protocol'

test('the real billing panel expands precise records, shows stale balances, and offers reauthentication', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const overview: BillingOverview = { account: { id: 'a', user_id: 'u', balance: '-23.4', quota: '15000', period_start_at: '2026-09-01T00:00:00Z', period_end_at: '2026-10-01T00:00:00Z' }, policy: { enabled: true }, fetchedAt: '2026-09-20T00:00:00Z' }
  const storeLoader = createSourceLoader({ '@/services/billing': { getBillingOverview: async () => ({ data: overview, error: null }), getCreditEntries: async () => ({ data: { items: [], total: 0, page: 1, page_size: 20 }, error: null }) } })
  const billing = storeLoader.load(storeLoader.source('features/billing/store.ts')).useBilling as UseBoundStore<StoreApi<BillingState>>
  billing.setState({ overview, entries: { page: 1, page_size: 20, total: 1, items: [{ id: 'entry', transaction_id: null, entry_type: 'refund', category: 'tool', item_name: 'Refunded tool', credit_delta: '0.000125', balance_after: '-8.4', mode: 'remote', occurred_at: '2026-09-19T01:02:03Z' }] } })
  const translation = fakeTranslation().useTranslation()
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    'react-i18next': { useTranslation: () => ({ ...translation, i18n: { language: 'en-US' } }) },
    './store': { useBilling: billing },
  })
  const { BillingPanel } = loader.load(loader.source('features/billing/BillingPanel.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let signIns = 0
  const panel = (ready: boolean) => React.createElement(TooltipProvider, null, React.createElement(BillingPanel, { ready, onSignIn: () => signIns++ }))
  await React.act(async () => root.render(panel(false)))
  assert.ok(container.querySelector('[data-slot="card"]'))
  assert.ok(container.querySelector('table[data-slot="table"]'))
  assert.equal(container.querySelectorAll('[data-slot="select-trigger"].billing-filter-select').length, 3, 'all billing dropdowns expose the scoped raised style hook')
  assert.equal(container.querySelector('[data-slot="input"]')?.classList.contains('billing-filter-select'), false, 'the search input retains its inset style')
  assert.doesNotMatch(container.textContent!, /billing\.(periodEnds|balanceHint|updatedAt|entriesHint)/, 'explanations do not occupy the overview or records layout')
  assert.doesNotMatch(container.textContent!, /billing\.(frozen|available)/, 'the overview shows the balance and allowance only')
  assert.match(container.textContent!, /−23\.4/)
  assert.match(container.textContent!, /billing\.status\.insufficient/)
  assert.match(container.textContent!, /\+0\.000125/)
  const balanceHint = container.querySelector<HTMLButtonElement>('[aria-label="billing.explain label=billing.balance"]')!
  await React.act(async () => {
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    balanceHint.focus()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await dom.settle()
  assert.equal(document.activeElement, balanceHint)
  assert.match(document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent ?? '', /billing\.balanceHint/, 'the explanation is available to keyboard users')
  const details = container.querySelector<HTMLButtonElement>('button[aria-label^="billing.entryLabel"]')!
  const row = details.closest('tr')!
  const item = row.querySelectorAll('td')[1]!.querySelector('span')!
  const selection = window.getSelection()!
  const range = document.createRange()
  range.selectNodeContents(item)
  selection.removeAllRanges()
  selection.addRange(range)
  assert.equal(selection.isCollapsed, false, 'the selected value forms a real range')
  assert.equal(row.contains(selection.anchorNode), true, 'the selected value belongs to its billing row')
  await React.act(async () => item.click())
  assert.equal(details.getAttribute('aria-expanded'), 'false', 'copying a row value does not toggle its details')
  selection.removeAllRanges()
  await React.act(async () => item.click())
  assert.equal(details.getAttribute('aria-expanded'), 'true', 'ordinary row clicks still expand details')
  await React.act(async () => details.click())
  assert.equal(details.getAttribute('aria-expanded'), 'false', 'the explicit action can collapse details')
  await React.act(async () => details.click())
  await dom.settle()
  assert.equal(details.getAttribute('aria-expanded'), 'true')
  assert.ok(container.querySelector('[aria-label="billing.explain label=billing.balanceAfter"]'))
  assert.doesNotMatch(container.textContent!, /billing\.balanceAfterHint/)
  assert.match(container.textContent!, /billing\.modes\.remote/)
  assert.equal(container.querySelector('[aria-label="billing.copyTransaction"]'), null, 'null transaction IDs have no copy action')
  await React.act(async () => billing.setState({ entries: { page: 1, page_size: 20, total: 1, items: [{ id: 'future', transaction_id: null, entry_type: 'grant', category: 'video', item_name: 'Future item', credit_delta: '5', balance_after: '10', mode: '', occurred_at: '2026-09-19T01:02:03Z' }] } }))
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="billing.entryLabel"]')!.click())
  assert.match(container.textContent!, /billing\.categories\.video defaultValue=video/, 'categories added by the server later fall back to their raw value')
  assert.match(container.textContent!, /billing\.entryTypes\.grant defaultValue=grant/)
  assert.doesNotMatch(container.textContent!, /billing\.mode\b/, 'an entry without a billing method omits that row')
  await React.act(async () => billing.setState({ overviewIssue: 'unavailable' }))
  assert.match(container.textContent!, /billing\.stale/)
  assert.match(container.textContent!, /−23\.4/)
  assert.doesNotMatch(container.textContent!, /billing\.status\.reserved/)
  await React.act(async () => billing.setState({ overviewIssue: null, entries: null, entriesIssue: 'unsupported' }))
  assert.match(container.textContent!, /billing\.errors\.entriesUnsupported/)
  assert.doesNotMatch(container.textContent!, /billing\.errors\.unsupported/)
  assert.match(container.textContent!, /−23\.4/, 'missing consumption history does not hide the balance')
  await React.act(async () => {
    billing.setState({ overview: null, overviewIssue: 'unauthorized' })
    root.render(panel(true))
  })
  // A reauthentication action uses the existing sign-in flow supplied by the settings page.
  await React.act(async () => billing.setState({ overview: null, overviewIssue: 'unauthorized' }))
  const signIn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'billing.signIn')!
  assert.ok(signIn)
  await React.act(async () => signIn.click())
  assert.equal(signIns, 1)
})

test('billing polling stops while hidden and on unmount, then catches up on foreground', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let visible = false, calls = 0
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible ? 'visible' : 'hidden' })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-09-20T00:00:00Z') })
  const loader = createSourceLoader({ '@/services/billing': { getBillingOverview: async () => { calls++; return { data: null, error: 'unavailable' } } } })
  const { BillingSync } = loader.load(loader.source('features/billing/BillingSync.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(BillingSync, { ready: true })))
  await React.act(async () => t.mock.timers.tick(60_000))
  assert.equal(calls, 0)
  await React.act(async () => { visible = true; document.dispatchEvent(new window.Event('visibilitychange')); t.mock.timers.tick(0) })
  assert.equal(calls, 1)
  await React.act(async () => { visible = false; document.dispatchEvent(new window.Event('visibilitychange')); t.mock.timers.tick(90_000) })
  assert.equal(calls, 1)
  await React.act(async () => { visible = true; document.dispatchEvent(new window.Event('visibilitychange')); t.mock.timers.tick(0) })
  assert.equal(calls, 2)
  await React.act(async () => root.render(null))
  await React.act(async () => t.mock.timers.tick(600_000))
  assert.equal(calls, 2)
})
