/**
 * [INPUT]: 依赖真实积分组件、Base UI、隔离 DOM 与查询和剪贴板替身。
 * [OUTPUT]: 验证余额详情及精确复制、明细展开、错误恢复与轮询生命周期；验证十语历史交易、分页、跨语言复制回执。
 * [POS]: 积分页面的交互回归；剪贴板和账号服务均在本地替换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { StoreApi, UseBoundStore } from 'zustand'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import type { BillingState } from '../src/features/billing/store.ts'
import type { BillingOverview, CreditEntriesQuery, CreditEntry } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'

test('balance details expose and copy the original precision, including updates and clipboard failures', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const copied: string[] = [], messages: string[] = []
  let failCopy = false
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => {
    if (failCopy) throw new Error('Clipboard denied')
    copied.push(value)
  } } })
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    'react-i18next': { useTranslation: () => {
      const { t } = fakeTranslation('en-US').useTranslation()
      return { t, i18n: { t, language: 'en-US' } }
    } },
    sonner: { toast: { success: (value: string) => messages.push(value), error: (value: string) => messages.push(value) } },
  })
  const { CreditBalance } = loader.load(loader.source('features/billing/CreditBalance.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(CreditBalance, { value: '11495.628588' })))
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  assert.equal(trigger.textContent, '11,495.63')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  await React.act(async () => trigger.click())
  await dom.settle()
  const details = document.querySelector<HTMLElement>('[data-slot="popover-content"][data-open]')!
  assert.ok(details)
  assert.match(details.textContent!, /11,495\.628588/)
  const copy = details.querySelector<HTMLButtonElement>('[aria-label="billing.copyBalance"]')!
  await React.act(async () => copy.click())
  assert.deepEqual(copied, ['11495.628588'], 'copy retains all decimals and omits localized grouping')
  assert.equal(messages.at(-1), 'billing.balanceCopied')

  await React.act(async () => root.render(React.createElement(CreditBalance, { value: '-0.000001' })))
  assert.equal(trigger.textContent, '>−0.01')
  assert.match(details.textContent!, /−0\.000001/)
  await React.act(async () => copy.click())
  assert.equal(copied.at(-1), '-0.000001', 'refresh uses the latest original value and an ordinary minus sign')
  failCopy = true
  await React.act(async () => copy.click())
  assert.equal(messages.at(-1), 'billing.copyFailed')
  assert.equal(copied.length, 2)
})

test('十语热切换保留展开的上一期扣费和原始交易编号，数量、余额与复制回执跟随窗口语言', async t => {
  const dom = createMarkdownDom()
  const root = createRequire(import.meta.url)('react-dom/client').createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(option => option.value))
  const entry: CreditEntry = { id: 'charge', transaction_id: 'pay-0123ABC', category: 'environment', mode: 'remote', item_name: 'Atlas — أرشيف',
    entry_type: 'charge', credit_delta: '-0.000125', balance_after: '98.000125', occurred_at: '2026-08-31T23:59:59Z' }
  const queries: CreditEntriesQuery[] = []
  const copied: string[] = [], messages: string[] = []
  let completeCopy: () => void = () => assert.fail('no clipboard request')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (v: string) => {
    copied.push(v)
    return new Promise<void>(resolve => { completeCopy = resolve })
  } } })
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    sonner: { toast: { success: (message: string) => messages.push(message) } },
    '@/services/billing': {
      getBillingOverview: async () => ({ data: { account: { balance: '-0.000001', quota: '100', period_end_at: '2026-10-01T00:00:00Z' }, policy: { enabled: true } }, error: null }),
      getCreditEntries: async (query: CreditEntriesQuery) => {
        queries.push(query)
        return { data: { items: [entry], total: 12_345, page: query.page, page_size: 20 }, error: null }
      },
    },
  })
  const billing = loader.load(loader.source('features/billing/store.ts')).useBilling as UseBoundStore<StoreApi<BillingState>>
  billing.getState().setFilters({ period: 'all' })
  billing.getState().setPage(2)
  const { BillingPanel } = loader.load(loader.source('features/billing/BillingPanel.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  await React.act(async () => root.render(React.createElement(TooltipProvider, null, React.createElement(BillingPanel, { ready: true, onSignIn: () => undefined }))))
  const button = document.querySelector<HTMLButtonElement>('tbody button[aria-controls], tbody button[aria-expanded]')!
  await React.act(async () => button.click())
  const details = document.getElementById(button.getAttribute('aria-controls')!)!
  assert.ok(details)
  const copy = details.querySelector<HTMLButtonElement>('button[title]')!
  await React.act(async () => copy.click())
  for (const { value: language } of DESKTOP_LOCALES) {
    await React.act(async () => { await i18n.changeLanguage(language) })
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    assert.equal(document.getElementById(details.id), details)
    assert.equal(details.querySelector('bdi.font-mono')?.textContent, 'pay-0123ABC')
    assert.ok(details.textContent!.includes(i18n.t('billing.entryTypes.charge')), language)
    assert.ok(details.textContent!.includes(i18n.t('billing.balanceAfter')), language)
    assert.ok(details.textContent!.includes(new Intl.NumberFormat(language, { maximumFractionDigits: 6 }).format(98.000125)), language)
    assert.ok(document.body.textContent!.includes(i18n.t('billing.total', { count: 12345 })), language)
    assert.ok(document.body.textContent!.includes(`${(2).toLocaleString(language)} / ${(618).toLocaleString(language)}`))
    assert.equal(document.querySelector('tbody bdi')?.textContent, entry.item_name)
    if (language === 'ru-RU') assert.equal(i18n.t('billing.periods.30d'), 'Последние 30 дней')
    if (language === 'fr-FR') assert.equal(i18n.t('billing.entryTypes.charge'), 'Débit')
  }
  assert.equal(i18n.language, 'ar')
  assert.equal(i18n.t('billing.entryTypes.charge'), 'خصم')
  assert.equal(i18n.t('billing.total', { count: 2 }), 'معاملتان')
  await React.act(async () => completeCopy())
  assert.deepEqual(messages, ['تم نسخ رقم المعاملة'])
  assert.deepEqual(copied, ['pay-0123ABC'])
  assert.deepEqual(queries, [{ page: 2, page_size: 20 }])
})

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
    'react-i18next': { useTranslation: () => ({ ...translation, i18n: { language: 'en-US', t: translation.t } }) },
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
