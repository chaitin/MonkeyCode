/**
 * [INPUT]: 依赖积分协议的十进制字符串、百万分之一整数转换及 Intl 本地化能力。
 * [OUTPUT]: 提供完整精度及两位小数余额格式化、日期格式化、余额状态和筛选查询转换。
 * [POS]: 积分模块的纯函数边界；展示和查询共用，不发起请求或修改账户数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { creditUnits, type BillingOverview, type CreditAmount, type CreditEntriesQuery } from '@monkeyai/protocol'

const CREDIT_SCALE = 1_000_000n

export function formatCredits(value: CreditAmount, locale: string, signed = false): string {
  const units = creditUnits(value)
  const absolute = units < 0n ? -units : units
  const fraction = (absolute % CREDIT_SCALE).toString().padStart(6, '0').replace(/0+$/, '')
  const formatter = new Intl.NumberFormat(locale)
  const decimal = formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  return (units < 0n ? '−' : signed && units > 0n ? '+' : '') + formatter.format(absolute / CREDIT_SCALE) + (fraction ? decimal + fraction : '')
}

/** 余额卡片四舍五入到两位；非零微额保留方向，不能显示成零余额。 */
export function formatCreditBalance(value: CreditAmount, locale: string) {
  const units = creditUnits(value)
  const absolute = units < 0n ? -units : units
  const unitsPerCent = CREDIT_SCALE / 100n
  const tiny = absolute > 0n && absolute < unitsPerCent
  const cents = tiny ? 1n : (absolute + unitsPerCent / 2n) / unitsPerCent
  const formatter = new Intl.NumberFormat(locale)
  const decimal = formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  return {
    comparison: tiny ? (units < 0n ? '>' : '<') : '',
    integer: (units < 0n ? '−' : '') + formatter.format(cents / 100n),
    fraction: decimal + (cents % 100n).toString().padStart(2, '0'),
  }
}

export type CreditStatus = 'normal' | 'disabled' | 'insufficient' | 'low'
export function creditStatus(overview: BillingOverview): CreditStatus {
  if (overview.policy?.enabled === false) return 'disabled'
  if (overview.policy?.enabled !== true) return 'normal'
  const b = creditUnits(overview.account.balance), q = creditUnits(overview.account.quota)
  if (b <= 0n) return 'insufficient'
  // 余额不到本周期额度的一成时提醒
  if (q > 0n && b * 10n <= q) return 'low'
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
