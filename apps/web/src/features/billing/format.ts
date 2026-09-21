import { creditUnits, type BillingOverview, type CreditAmount, type CreditEntriesQuery } from '@monkeyai/protocol'

export function formatCredits(value: CreditAmount, locale: string, signed = false): string {
  const units = creditUnits(value)
  const absolute = units < 0n ? -units : units
  const fraction = (absolute % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  const formatter = new Intl.NumberFormat(locale)
  const decimal = formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  return (units < 0n ? '−' : signed && units > 0n ? '+' : '') + formatter.format(absolute / 1_000_000n) + (fraction ? decimal + fraction : '')
}

/** 侧栏这类一眼看量级的位置：四舍五入到两位小数。完整的六位精度留给账单面板和流水。 */
export function formatCreditsShort(value: CreditAmount, locale: string): string {
  const units = creditUnits(value)
  const absolute = units < 0n ? -units : units
  // 微积分单位 → 以 0.01 为单位四舍五入，再拆成整数和小数两截，全程用 bigint，避免大额掉精度
  const rounded = (absolute + 5_000n) / 10_000n
  const cents = (rounded % 100n).toString().padStart(2, '0').replace(/0+$/, '')
  const formatter = new Intl.NumberFormat(locale)
  const decimal = formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  return (units < 0n ? '−' : '') + formatter.format(rounded / 100n) + (cents ? decimal + cents : '')
}

export type CreditStatus = 'normal' | 'disabled' | 'reserved' | 'insufficient' | 'low'
export function creditStatus(overview: BillingOverview): CreditStatus {
  if (overview.policy?.enabled === false) return 'disabled'
  if (overview.policy?.enabled !== true) return 'normal'
  const { balance, frozen, available, quota } = overview.account
  const b = creditUnits(balance), f = creditUnits(frozen), a = creditUnits(available), q = creditUnits(quota)
  if (b > 0n && a <= 0n && f > 0n) return 'reserved'
  if (b <= 0n) return 'insufficient'
  if (f === 0n && a > 0n && q > 0n && a * 10n <= q) return 'low'
  return 'normal'
}

export function formatBillingDate(value: string, locale: string, precise = false): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(precise ? { second: '2-digit', timeZoneName: 'short' } as const : {}) }).format(new Date(value))
}

export interface BillingFilters {
  period: 'today' | '7d' | '30d' | 'all' | 'custom'
  content: string
  category: NonNullable<CreditEntriesQuery['category']> | 'all'
  entryType: NonNullable<CreditEntriesQuery['entry_type']> | 'all'
  from: string
  until: string
}
export const defaultBillingFilters = (): BillingFilters => ({ period: '30d', content: '', category: 'all', entryType: 'all', from: '', until: '' })

function localDate(value: string): Date {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) throw new Error('invalid_dates')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year!, month! - 1, day!)
  if (date.getFullYear() !== year || date.getMonth() !== month! - 1 || date.getDate() !== day) throw new Error('invalid_dates')
  return date
}

/** 本地日历的日界，不能用固定的 24 小时跨越夏令时。 */
export function creditEntriesQuery(filters: BillingFilters, page = 1, now = new Date()): CreditEntriesQuery {
  const content = filters.content.trim()
  if (new TextEncoder().encode(content).length > 200) throw new Error('search_too_long')
  const query: CreditEntriesQuery = { page, page_size: 20, ...(content ? { content } : {}),
    ...(filters.category === 'all' ? {} : { category: filters.category }), ...(filters.entryType === 'all' ? {} : { entry_type: filters.entryType }) }
  if (filters.period !== 'all') {
    const start = filters.period === 'custom' ? localDate(filters.from) : new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = filters.period === 'custom' ? localDate(filters.until) : new Date(now.getFullYear(), now.getMonth(), now.getDate())
    end.setDate(end.getDate() + 1)
    if (filters.period === '7d') start.setDate(start.getDate() - 6)
    if (filters.period === '30d') start.setDate(start.getDate() - 29)
    if (start >= end) throw new Error('invalid_dates')
    query.from = start.toISOString()
    query.until = end.toISOString()
  }
  return query
}
