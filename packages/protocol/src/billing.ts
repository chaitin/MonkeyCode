/**
 * [INPUT]: 无模块依赖；接受服务端积分字符串和时间戳。
 * [OUTPUT]: 提供积分账户、消费记录、查询与结果契约，以及金额和时间校验、整数转换。
 * [POS]: 客户端与服务端适配共用的积分契约；跨进程传字符串，计算使用百万分之一整数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 服务端积分是十进制字符串，跨进程不转成浮点数。 */
export type CreditAmount = string
/** 已知取值，用于筛选和文案；记录里的取值见 CreditEntry。 */
export const BILLING_CATEGORIES = ['model', 'tool', 'image', 'environment', 'other'] as const
export const BILLING_MODES = ['local', 'remote'] as const
export const CREDIT_ENTRY_TYPES = ['charge', 'refund'] as const
export type BillingCategory = typeof BILLING_CATEGORIES[number]
export type BillingMode = typeof BILLING_MODES[number]
export type CreditEntryType = typeof CREDIT_ENTRY_TYPES[number]
/** 服务端以后新增的取值原样透传，旧客户端照常展示原文，不能因此整页不可用。 */
export type OpenEnum<T extends string> = T | (string & {})

export interface CreditAccount {
  id: string
  user_id: string
  version?: string
  balance: CreditAmount
  quota: CreditAmount
  period_start_at: string
  period_end_at: string
}

export interface BillingPolicy {
  enabled?: boolean
  charging_mode?: BillingMode
}

export interface BillingOverview {
  account: CreditAccount
  /** 设置读取失败或旧服务器没有计费设置时未知，不能推断为启用或禁用。 */
  policy: BillingPolicy | null
  fetchedAt: string
}

export interface CreditEntry {
  id: string
  transaction_id: string | null
  entry_type: OpenEnum<CreditEntryType>
  category: OpenEnum<BillingCategory>
  item_name: string
  credit_delta: CreditAmount
  balance_after: CreditAmount
  mode: OpenEnum<BillingMode>
  occurred_at: string
}

export interface CreditEntriesQuery {
  page?: number
  page_size?: number
  content?: string
  category?: BillingCategory
  mode?: BillingMode
  entry_type?: CreditEntryType
  from?: string
  until?: string
}

export interface CreditEntriesPage {
  items: CreditEntry[]
  total: number
  page: number
  page_size: number
}

/** 只返回可公开的原因，不将服务端错误正文或凭据带到前端。 */
export type BillingIssue = 'unsupported' | 'unauthorized' | 'forbidden' | 'unavailable' | 'invalid_response'
export type BillingResult<T> = { data: T; error: null } | { data: null; error: BillingIssue }

export function isCreditAmount(value: unknown): value is CreditAmount {
  return typeof value === 'string' && /^-?\d{1,18}(?:\.\d{1,6})?$/.test(value)
}

/** 百万分之一积分；仅用于精确比较，不经 JSON 传输。 */
export function creditUnits(value: CreditAmount): bigint {
  if (!isCreditAmount(value)) throw new Error('Invalid credit amount')
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const units = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return negative ? -units : units
}

export function isBillingTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
}
