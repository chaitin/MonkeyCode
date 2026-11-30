/**
 * [INPUT]: 依赖积分纯函数、真实 store 及查询服务替身。
 * [OUTPUT]: 验证完整精度、余额舍入与微额、状态、筛选、刷新和响应隔离。
 * [POS]: 积分模块的逻辑回归；不访问真实计费服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'
import { creditEntriesQuery, creditStatus, defaultBillingFilters, formatBillingDate, formatCreditBalance, formatCredits } from '../src/features/billing/format.ts'
import { nextBillingRefresh } from '../src/features/billing/refresh.ts'
import type { BillingState } from '../src/features/billing/store.ts'
import type { BillingOverview, BillingResult, CreditEntriesPage } from '@monkeyai/protocol'
import type { StoreApi, UseBoundStore } from 'zustand'

const overview = (balance = '10'): BillingOverview => ({ account: { id: 'account', user_id: 'user', balance, quota: '100', period_start_at: '2026-09-01T00:00:00+08:00', period_end_at: '2026-10-01T00:00:00+08:00' }, policy: { enabled: true }, fetchedAt: new Date().toISOString() })
const empty = (page = 1): CreditEntriesPage => ({ items: [], total: 0, page, page_size: 20 })
function fixture(api: { getBillingOverview?: (force?: boolean) => Promise<BillingResult<BillingOverview>>; getCreditEntries?: (query: unknown) => Promise<BillingResult<CreditEntriesPage>> } = {}) {
  const loader = createSourceLoader({ '@/services/billing': { getBillingOverview: async () => ({ data: overview(), error: null }), getCreditEntries: async () => ({ data: empty(), error: null }), ...api } })
  return loader.load(loader.source('features/billing/store.ts')).useBilling as UseBoundStore<StoreApi<BillingState>>
}

test('credit display preserves all six digits, signs, large values, and zero', () => {
  assert.equal(formatCredits('999999999999999999.999999', 'en-US'), '999,999,999,999,999,999.999999')
  assert.equal(formatCredits('-0.000001', 'zh-CN'), '−0.000001')
  assert.equal(formatCredits('0.480000', 'en-US', true), '+0.48')
  assert.equal(formatCredits('-0.000000', 'en-US', true), '0')
  assert.equal(formatCredits('12.000000', 'zh-CN'), '12')
})

test('balance display rounds to two decimals with exact carries and localized grouping', () => {
  assert.deepEqual(formatCreditBalance('11495.628588', 'zh-CN'), { comparison: '', integer: '11,495', fraction: '.63' })
  for (const [value, integer, fraction] of [
    ['1.005', '1', '.01'],
    ['1.004999', '1', '.00'],
    ['999.995', '1,000', '.00'],
    ['-999.995', '−1,000', '.00'],
    ['999999999999999999.999999', '1,000,000,000,000,000,000', '.00'],
    ['-999999999999999999.999999', '−1,000,000,000,000,000,000', '.00'],
    ['12', '12', '.00'],
    ['0', '0', '.00'],
    ['-0.000000', '0', '.00'],
    ['0.01', '0', '.01'],
    ['-0.01', '−0', '.01'],
  ] as const) {
    assert.deepEqual(formatCreditBalance(value, 'en-US'), { comparison: '', integer, fraction }, value)
  }
  assert.deepEqual(formatCreditBalance('11495.628588', 'de-DE'), { comparison: '', integer: '11.495', fraction: ',63' })
})

test('云电脑六位小数、超大估价和微额余额使用当地数字及正负号方向', () => {
  const locale = 'ar-EG'
  const integer = new Intl.NumberFormat(locale)
  const signed = new Intl.NumberFormat(locale, { signDisplay: 'always' })
  assert.equal(formatCredits('999999999999999999.000001', locale), integer.format(999999999999999999n) + '٫٠٠٠٠٠١')
  assert.equal(formatCredits('0.0012', locale, true), signed.format(0) + '٫٠٠١٢')
  assert.deepEqual(formatCreditBalance('-0.000001', locale), {
    comparison: '>', integer: integer.format(-0).replace('-', '−'), fraction: '٫٠١',
  })
  assert.equal(formatCredits('1000000000000000000.500001', 'de-DE'), '1.000.000.000.000.000.000,500001')
  assert.equal(formatBillingDate('unconfirmed', locale, true), 'unconfirmed')
})

test('nonzero balances below 0.01 preserve their sign and never appear as zero', () => {
  for (const value of ['0.000001', '0.004999', '0.005', '0.009999']) {
    assert.deepEqual(formatCreditBalance(value, 'en-US'), { comparison: '<', integer: '0', fraction: '.01' })
    assert.deepEqual(formatCreditBalance(`-${value}`, 'en-US'), { comparison: '>', integer: '−0', fraction: '.01' })
  }
})

test('status follows the balance as sent; policy unknown or disabled suppresses warnings', () => {
  const value = overview('-23.4')
  assert.equal(creditStatus(value), 'insufficient')
  assert.equal(creditStatus(overview('0')), 'insufficient')
  value.policy = null
  assert.equal(creditStatus(value), 'normal')
  value.policy = { enabled: false }
  assert.equal(creditStatus(value), 'disabled')
  assert.equal(creditStatus(overview('-8.4')), 'insufficient')
  assert.equal(creditStatus(overview('10')), 'low')
  assert.equal(creditStatus(overview('10.000001')), 'normal')
  const noQuota = overview('1'); noQuota.account.quota = '0'
  assert.equal(creditStatus(noQuota), 'normal')
})

test('date ranges use local calendar boundaries across DST and inclusive end dates', () => {
  const old = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  try {
    const filters = { ...defaultBillingFilters(), period: 'custom' as const, from: '2026-03-08', until: '2026-03-08' }
    const query = creditEntriesQuery(filters)
    assert.equal(query.from, '2026-03-08T08:00:00.000Z')
    assert.equal(query.until, '2026-03-09T07:00:00.000Z')
    assert.throws(() => creditEntriesQuery({ ...filters, from: '2026-02-30' }))
    assert.throws(() => creditEntriesQuery({ ...filters, from: '2026-03-09' }))
    assert.throws(() => creditEntriesQuery({ ...filters, content: '中'.repeat(67) }))
    const all = creditEntriesQuery({ ...filters, period: 'all' })
    assert.equal(all.from, undefined)
    assert.equal(all.until, undefined)
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old }
})

test('switching accounts drops late overview and entry responses, including pending flags', async () => {
  let finishOverview!: (result: BillingResult<BillingOverview>) => void
  let finishEntries!: (result: BillingResult<CreditEntriesPage>) => void
  const store = fixture({ getBillingOverview: () => new Promise(resolve => { finishOverview = resolve }), getCreditEntries: () => new Promise(resolve => { finishEntries = resolve }) })
  const a = store.getState().refreshOverview(), b = store.getState().loadEntries()
  store.getState().reset()
  finishOverview({ data: overview('99'), error: null }); finishEntries({ data: empty(), error: null })
  await Promise.all([a, b])
  assert.equal(store.getState().overview, null)
  assert.equal(store.getState().entries, null)
  assert.equal(store.getState().overviewLoading, false)
  assert.equal(store.getState().entriesLoading, false)
})

test('old filter responses cannot overwrite a newer query or its loading state', async () => {
  const responses: ((r: BillingResult<CreditEntriesPage>) => void)[] = []
  const store = fixture({ getCreditEntries: () => new Promise(resolve => responses.push(resolve)) })
  const old = store.getState().loadEntries()
  store.getState().setFilters({ category: 'tool' })
  const current = store.getState().loadEntries()
  responses[0]({ data: { ...empty(), total: 50 }, error: null })
  await old
  assert.equal(store.getState().entriesLoading, true)
  assert.equal(store.getState().entries, null)
  responses[1]({ data: empty(), error: null })
  await current
  assert.equal(store.getState().entries?.total, 0)
})

test('temporary failures keep the last value with an error, while an expired identity clears it', async () => {
  let failure: 'unavailable' | 'unauthorized' | null = null
  const store = fixture({ getBillingOverview: async () => failure ? { data: null, error: failure } : { data: overview(), error: null } })
  await store.getState().refreshOverview()
  failure = 'unavailable'
  await store.getState().refreshOverview(true)
  assert.equal(store.getState().overview?.account.balance, '10')
  assert.equal(store.getState().overviewIssue, 'unavailable')
  failure = 'unauthorized'
  await store.getState().refreshOverview(true)
  assert.equal(store.getState().overview, null)
  assert.equal(store.getState().overviewIssue, 'unauthorized')
})

test('activity during a read remains invalidated and history is not automatically reordered', async () => {
  let finish!: (r: BillingResult<BillingOverview>) => void
  const store = fixture({ getBillingOverview: () => new Promise(resolve => { finish = resolve }) })
  await store.getState().loadEntries()
  const reading = store.getState().refreshOverview()
  store.getState().invalidate()
  finish({ data: overview(), error: null })
  await reading
  assert.equal(store.getState().overviewRevision, 0)
  assert.equal(store.getState().activityRevision, 1)
  assert.equal(store.getState().entriesStale, true)
  assert.equal(store.getState().page, 1)
  const state = store.getState()
  assert.equal(nextBillingRefresh(state, state.lastAttempt), Math.max(state.activityAt + 1000, state.lastAttempt + 3000))
})

test('refresh deadlines handle active tasks, period rollover, and blocked reads without settlement followups', () => {
  const state = fixture().getState()
  state.lastAttempt = Date.parse('2026-09-30T15:59:50Z')
  state.overview = overview()
  assert.equal(nextBillingRefresh(state, state.lastAttempt), Date.parse('2026-09-30T16:00:00Z') + 50)
  state.overview = null
  // 只在积分页打开期间调度，固定 15 秒一档
  assert.equal(nextBillingRefresh(state, state.lastAttempt), state.lastAttempt + 15000)
  state.overviewIssue = 'unsupported'
  assert.equal(nextBillingRefresh(state, state.lastAttempt), null)
  state.overviewIssue = 'unauthorized'
  assert.equal(nextBillingRefresh(state, state.lastAttempt), null)
  state.overviewIssue = null
  // 没有冻结结算要等：活动之后不再追加补刷，按常规间隔走
  state.overview = { ...overview(), account: { ...overview().account, period_end_at: '2027-01-01T00:00:00Z' } }
  state.activityAt = state.lastAttempt - 2000
  assert.equal(nextBillingRefresh(state, state.lastAttempt), state.lastAttempt + 15000)
})
