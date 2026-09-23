import { BILLING_MODES, creditUnits, isBillingTimestamp, isCreditAmount, MONKEYAI_METHODS as M, type BillingIssue, type BillingOverview, type BillingPolicy, type BillingResult, type CreditAccount, type CreditEntriesPage, type CreditEntriesQuery, type CreditEntry } from '@monkeyai/protocol'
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

/** 展示用的枚举：服务端新增的取值原样保留，不当作格式错误。 */
const label = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64

/** 单条记录格式不对只丢这一条；影响整页可信度的问题（分页、重复记录）才整页失败。 */
function entry(raw: unknown): CreditEntry {
  const e = object(raw)
  if (!id(e.id)) throw new Error('Invalid credit entry id')
  if (!isCreditAmount(e.credit_delta) || !isCreditAmount(e.balance_after)) throw new Error(`Invalid credit entry ${e.id}: amount`)
  if (!isBillingTimestamp(e.occurred_at)) throw new Error(`Invalid credit entry ${e.id}: occurred_at`)
  if (!label(e.entry_type)) throw new Error(`Invalid credit entry ${e.id}: entry_type`)
  if ((e.entry_type === 'charge' && creditUnits(e.credit_delta) > 0n) || (e.entry_type === 'refund' && creditUnits(e.credit_delta) < 0n)) throw new Error(`Invalid credit entry ${e.id}: credit_delta sign`)
  return {
    id: e.id, transaction_id: id(e.transaction_id) ? e.transaction_id : null, entry_type: e.entry_type,
    category: label(e.category) ? e.category : 'other', item_name: typeof e.item_name === 'string' ? e.item_name : '',
    credit_delta: e.credit_delta, balance_after: e.balance_after, mode: label(e.mode) ? e.mode : '', occurred_at: e.occurred_at,
  }
}

function entries(value: unknown, query: CreditEntriesQuery): CreditEntriesPage {
  const v = object(value)
  if (!Number.isSafeInteger(v.total) || (v.total as number) < 0 || v.page !== (query.page ?? 1) || v.page_size !== (query.page_size ?? 20) ||
      !Array.isArray(v.items) || v.items.length > (v.page_size as number) || v.items.length > (v.total as number)) throw new Error('Invalid credit entries page')
  const seen = new Set<string>()
  const items: CreditEntry[] = []
  for (const raw of v.items) {
    let item: CreditEntry
    try { item = entry(raw) } catch (error) {
      console.warn(`[billing] skipped credit entry: ${(error as Error).message}`)
      continue
    }
    if (seen.has(item.id)) throw new Error(`Invalid credit entries page: duplicate entry ${item.id}`)
    seen.add(item.id)
    items.push(item)
  }
  return { items, total: v.total as number, page: v.page as number, page_size: v.page_size as number }
}

function issue(error: unknown, path: string): BillingIssue {
  if (!(error instanceof ApiError)) {
    // 原因只进 runtime 日志，不带到前端；服务端返回的正文可能含内部字段。
    console.warn(`[billing] invalid response from ${path}: ${error instanceof Error ? error.message : String(error)}`)
    return 'invalid_response'
  }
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
          if (billing.enabled !== undefined && typeof billing.enabled !== 'boolean') throw new Error('Invalid billing policy')
          // 不认识的计费方式当作未知，不连累 enabled。
          const mode = BILLING_MODES.find(value => value === billing.charging_mode)
          this.policy = { ...(billing.enabled === undefined ? {} : { enabled: billing.enabled }), ...(mode ? { charging_mode: mode } : {}) }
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
      return { data: null, error: issue(error, '/api/v1/billing/account') }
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
      return { data: null, error: issue(error, '/api/v1/billing/entries') }
    }
  }
}
