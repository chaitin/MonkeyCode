/**
 * [INPUT]: 依赖 Zustand、积分查询服务及筛选参数转换。
 * [OUTPUT]: 提供 useBilling、BillingState 与 EntriesIssue，保存概览、消费记录及查询状态。
 * [POS]: 积分模块的内存状态；合并在途请求，通过纪元和序号阻止旧账号、旧筛选响应回写。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { BillingIssue, BillingOverview, CreditEntriesPage } from '@monkeyai/protocol'
import { getBillingOverview, getCreditEntries } from '@/services/billing'
import { creditEntriesQuery, defaultBillingFilters, type BillingFilters } from './format'

export type EntriesIssue = BillingIssue | 'invalid_dates' | 'search_too_long'
export interface BillingState {
  overview: BillingOverview | null
  overviewIssue: BillingIssue | null
  overviewLoading: boolean
  lastAttempt: number
  activityRevision: number
  overviewRevision: number
  activityAt: number
  entries: CreditEntriesPage | null
  entriesIssue: EntriesIssue | null
  entriesLoading: boolean
  entriesStale: boolean
  filters: BillingFilters
  page: number
  reset(): void
  invalidate(): void
  refreshOverview(force?: boolean): Promise<void>
  loadEntries(): Promise<void>
  setFilters(filters: Partial<BillingFilters>): void
  setPage(page: number): void
}

const initial = () => ({ overview: null, overviewIssue: null, overviewLoading: false, lastAttempt: 0, activityRevision: 0, overviewRevision: 0, activityAt: 0,
  entries: null, entriesIssue: null, entriesLoading: false, entriesStale: false, filters: defaultBillingFilters(), page: 1 })

/** 仅保存当前连接的数据；纪元和查询序号分别阻止旧账号、旧筛选的响应回写。 */
export const useBilling = create<BillingState>((set, get) => {
  let epoch = 0, querySequence = 0
  let pendingOverview: Promise<void> | null = null
  let pendingEntries: Promise<void> | null = null

  const clearEntries = () => {
    querySequence++
    pendingEntries = null
    return { entries: null, entriesIssue: null, entriesLoading: false, entriesStale: false }
  }

  return {
    ...initial(),
    reset: () => { epoch++; querySequence++; pendingOverview = null; pendingEntries = null; set(initial()) },
    invalidate: () => set(s => ({ activityRevision: s.activityRevision + 1, activityAt: Date.now(), entriesStale: s.entries !== null || s.entriesStale })),
    setFilters: filters => set(s => ({ ...clearEntries(), filters: { ...s.filters, ...filters }, page: 1 })),
    setPage: page => {
      if (!Number.isInteger(page) || page < 1 || page > 100_000 || page === get().page) return
      set({ ...clearEntries(), page })
    },
    refreshOverview: (force = false) => {
      if (pendingOverview) return pendingOverview
      const current = epoch, revision = get().activityRevision
      set({ overviewLoading: true, lastAttempt: Date.now() })
      const promise = (async () => {
        try {
          const result = await getBillingOverview(force)
          if (epoch !== current) return
          if (result.error) {
            set({ overviewIssue: result.error, ...(result.error === 'unavailable' || result.error === 'invalid_response' ? {} : { overview: null }) })
          } else {
            const before = get().overview?.account
            const after = result.data.account
            const changed = before && (before.id !== after.id || before.version !== after.version || before.balance !== after.balance)
            set(s => ({ overview: result.data, overviewIssue: null, entriesStale: s.entriesStale || Boolean(changed && s.entries) }))
          }
        } catch {
          if (epoch === current) set({ overviewIssue: 'unavailable' })
        } finally {
          if (epoch === current) { pendingOverview = null; set({ overviewLoading: false, overviewRevision: revision }) }
        }
      })()
      pendingOverview = promise
      return promise
    },
    loadEntries: () => {
      if (pendingEntries) return pendingEntries
      let query
      try { query = creditEntriesQuery(get().filters, get().page) }
      catch (error) {
        set({ entriesIssue: error instanceof Error && error.message === 'search_too_long' ? 'search_too_long' : 'invalid_dates', entries: null })
        return Promise.resolve()
      }
      const current = epoch, sequence = ++querySequence, revision = get().activityRevision
      set({ entriesLoading: true, entriesIssue: null })
      const promise = (async () => {
        try {
          const result = await getCreditEntries(query)
          if (epoch !== current || sequence !== querySequence) return
          if (result.error) set({ entriesIssue: result.error, ...(result.error === 'unavailable' || result.error === 'invalid_response' ? {} : { entries: null }) })
          else {
            const lastPage = Math.max(1, Math.min(100_000, Math.ceil(result.data.total / result.data.page_size)))
            if (query.page! > lastPage) set({ page: lastPage, entries: null })
            else set({ entries: result.data, entriesStale: revision !== get().activityRevision })
          }
        } catch {
          if (epoch === current && sequence === querySequence) set({ entriesIssue: 'unavailable' })
        } finally {
          if (epoch === current && sequence === querySequence) { pendingEntries = null; set({ entriesLoading: false }) }
        }
      })()
      pendingEntries = promise
      return promise
    },
  }
})
