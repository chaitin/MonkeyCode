import { creditUnits, isBillingTimestamp, isCreditAmount, MONKEYAI_METHODS as M, type BillingIssue, type BillingOverview, type BillingPolicy, type BillingResult, type CreditAccount, type CreditEntriesPage, type CreditEntriesQuery, type CreditEntry } from '@monkeyai/protocol'
import { AgentApi, ApiError } from './api.ts'

const ACCOUNT_TTL = 3_000
const POLICY_TTL = 5 * 60_000
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid billing response')
  return value as Record<string, unknown>
}
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128

function account(value: unknown, userId: string): CreditAccount {
  const v = object(value)
  if (!id(v.id) || v.user_id !== userId || (v.version !== undefined && typeof v.version !== 'string') ||
      !isCreditAmount(v.balance) || !isCreditAmount(v.frozen) || !isCreditAmount(v.available) || !isCreditAmount(v.quota) ||
      !isBillingTimestamp(v.period_start_at) || !isBillingTimestamp(v.period_end_at) || Date.parse(v.period_start_at) >= Date.parse(v.period_end_at)) throw new Error('Invalid credit account')
  if (creditUnits(v.frozen) < 0n || creditUnits(v.quota) < 0n || creditUnits(v.available) !== creditUnits(v.balance) - creditUnits(v.frozen)) throw new Error('Invalid credit balance')
  return { id: v.id, user_id: userId, ...(v.version === undefined ? {} : { version: v.version }), balance: v.balance, frozen: v.frozen, available: v.available, quota: v.quota, period_start_at: v.period_start_at, period_end_at: v.period_end_at }
}

function entries(value: unknown, query: CreditEntriesQuery): CreditEntriesPage {
  const v = object(value)
  if (!Number.isSafeInteger(v.total) || (v.total as number) < 0 || v.page !== (query.page ?? 1) || v.page_size !== (query.page_size ?? 20) ||
      !Array.isArray(v.items) || v.items.length > (v.page_size as number) || v.items.length > (v.total as number)) throw new Error('Invalid credit entries')
  const seen = new Set<string>()
  const items = v.items.map((raw): CreditEntry => {
    const e = object(raw)
    if (!id(e.id) || seen.has(e.id) || (e.transaction_id !== null && !id(e.transaction_id)) ||
        (e.entry_type !== 'charge' && e.entry_type !== 'refund') || (e.category !== 'model' && e.category !== 'tool' && e.category !== 'other') ||
        typeof e.item_name !== 'string' || !isCreditAmount(e.credit_delta) || !isCreditAmount(e.balance_after) ||
        (e.mode !== 'local' && e.mode !== 'remote') || !isBillingTimestamp(e.occurred_at)) throw new Error('Invalid credit entry')
    if ((e.entry_type === 'charge' && creditUnits(e.credit_delta) > 0n) || (e.entry_type === 'refund' && creditUnits(e.credit_delta) < 0n)) throw new Error('Invalid credit change')
    seen.add(e.id)
    return { id: e.id, transaction_id: e.transaction_id, entry_type: e.entry_type, category: e.category, item_name: e.item_name, credit_delta: e.credit_delta, balance_after: e.balance_after, mode: e.mode, occurred_at: e.occurred_at }
  })
  return { items, total: v.total as number, page: v.page as number, page_size: v.page_size as number }
}

function issue(error: unknown): BillingIssue {
  if (!(error instanceof ApiError)) return 'invalid_response'
  if (error.status === 401) return 'unauthorized'
  if (error.status === 403) return 'forbidden'
  if (error.status === 404 || error.status === 501) return 'unsupported'
  return 'unavailable'
}

/** 账号级只读查询。实例随 runtime/profile 销毁，凭据由既有 AgentApi 提供。 */
export class BillingClient {
  private readonly abort = new AbortController()
  private cache: BillingOverview | null = null
  private pending: Promise<BillingResult<BillingOverview>> | null = null
  private policy: BillingPolicy | null = null
  private policyAt = 0
  private policyEtag: string | null = null

  private readonly api: AgentApi
  private readonly userId: string
  constructor(api: AgentApi, userId: string) { this.api = api; this.userId = userId }

  stop(): void {
    this.abort.abort()
    this.cache = null
    this.policy = null
  }

  private async json(path: string): Promise<unknown> {
    const response = await this.api.fetch(path, { signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(10_000)]) })
    return response.json()
  }

  private async readPolicy(): Promise<BillingPolicy | null> {
    if (this.policyAt && Date.now() - this.policyAt < POLICY_TTL) return this.policy
    try {
      const response = await this.api.fetch('/api/v1/settings', {
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(5_000)]),
        headers: this.policyEtag ? { 'if-none-match': this.policyEtag } : {},
      })
      if (response.status !== 304) {
        const settings = object(object(await response.json()).settings)
        if (settings.billing === undefined) this.policy = null
        else {
          const billing = object(settings.billing)
          if ((billing.enabled !== undefined && typeof billing.enabled !== 'boolean') ||
              (billing.charging_mode !== undefined && billing.charging_mode !== 'local' && billing.charging_mode !== 'remote')) throw new Error('Invalid billing policy')
          this.policy = { ...(billing.enabled === undefined ? {} : { enabled: billing.enabled }), ...(billing.charging_mode === undefined ? {} : { charging_mode: billing.charging_mode }) }
        }
        this.policyEtag = response.headers.get('etag')
      }
      this.policyAt = Date.now()
      return this.policy
    } catch {
      // 旧策略不用于低积分判断；下次正常轮询即可重试，失败不影响账户查询。
      this.policy = null
      this.policyEtag = null
      this.policyAt = 0
      return null
    }
  }

  overview(refresh = false): Promise<BillingResult<BillingOverview>> {
    if (this.abort.signal.aborted) return Promise.resolve({ data: null, error: 'unavailable' })
    if (this.pending) return this.pending
    if (!refresh && this.cache && Date.now() - Date.parse(this.cache.fetchedAt) < ACCOUNT_TTL) return Promise.resolve({ data: this.cache, error: null })
    this.pending = this.readOverview().finally(() => { this.pending = null })
    return this.pending
  }

  private async readOverview(): Promise<BillingResult<BillingOverview>> {
    const [result, policy] = await Promise.allSettled([this.json('/api/v1/billing/account'), this.readPolicy()])
    if (this.abort.signal.aborted) return { data: null, error: 'unavailable' }
    try {
      if (result.status === 'rejected') throw result.reason
      const data = { account: account(result.value, this.userId), policy: policy.status === 'fulfilled' ? policy.value : null, fetchedAt: new Date().toISOString() }
      this.cache = data
      return { data, error: null }
    } catch (error) {
      this.cache = null
      return { data: null, error: issue(error) }
    }
  }

  async entries(input: CreditEntriesQuery): Promise<BillingResult<CreditEntriesPage>> {
    const query = M.billingEntries.params(input)
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) params.set(key, String(value))
    if (this.abort.signal.aborted) return { data: null, error: 'unavailable' }
    try {
      const data = entries(await this.json('/api/v1/billing/entries?' + params.toString()), query)
      return this.abort.signal.aborted ? { data: null, error: 'unavailable' } : { data, error: null }
    } catch (error) {
      return { data: null, error: issue(error) }
    }
  }
}
