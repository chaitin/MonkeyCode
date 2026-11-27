import type { EnvironmentBillingConfig } from "./environments"

export type Policy = {
  environment?: EnvironmentBillingConfig
  input_credits_per_million_tokens: string
  cached_input_credits_per_million_tokens: string
  output_credits_per_million_tokens: string
  quota_refresh_cycle: "daily" | "weekly" | "monthly"
  charging_mode: "local" | "remote"
  enabled: boolean
  pending_cycle?: string
  cycle_effective_at?: string
  revision: number
}
export type WalletInfo = {
  configured: boolean
  credentials_configured: boolean
  source?: "admin" | "environment"
  error?: string
  base_url?: string
  app_id?: number
  certificate_expires_at?: string
}
export type BillingSettings = {
  policy: Policy
  wallet: WalletInfo
  timezone: string
  next_refresh_at: string
}
export type QuotaGroup = {
  id: string
  parent_id: string | null
  name: string
  credits: string | null
  allow_inherit: boolean
}
export type QuotaUser = {
  id: string
  name: string
  email: string
  avatar_url?: string | null
  status: string
  group_ids: string[]
  effective_credits: string
  balance_credits?: string
  available_credits: string
  inherited_from: string
  external_user_id?: string
}
export type Quotas = {
  groups: QuotaGroup[]
  users: QuotaUser[]
  revision: number
  effective_at: string
}
export type QuotaMemberSort = "name-asc" | "credits-asc"

export function sortQuotaUsers(
  users: QuotaUser[],
  sort: QuotaMemberSort,
  locale: string
) {
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  })
  const balance = (value: string | undefined) => {
    if (!value || !/^-?\d+(?:\.\d{1,6})?$/.test(value)) return null
    const [whole, fraction = ""] = value.replace(/^-/, "").split(".")
    const units = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
    return value.startsWith("-") ? -units : units
  }
  return [...users].sort((a, b) => {
    const nameOrder =
      collator.compare(a.name || a.email || a.id, b.name || b.email || b.id) ||
      collator.compare(a.email, b.email) ||
      a.id.localeCompare(b.id)
    if (sort === "name-asc") return nameOrder
    const left = balance(a.balance_credits)
    const right = balance(b.balance_credits)
    if (left === null) return right === null ? nameOrder : 1
    if (right === null) return -1
    const order = left < right ? -1 : left > right ? 1 : 0
    return order || nameOrder
  })
}

export function userQuota(
  user: QuotaUser,
  groups: QuotaGroup[],
  changes: Record<string, string | null> = {}
) {
  const value = (id: string, saved: string | null) =>
    changes[`group:${id}`] !== undefined ? changes[`group:${id}`] : saved
  const rootCredits =
    groups.find((group) => group.parent_id === null)?.credits ?? "10000"
  const inheritedFrom = (id: string): string => {
    let group = groups.find((group) => group.id === id)
    for (let depth = 0; group && depth <= 100; depth++) {
      const credits = value(group.id, group.credits)
      if (credits !== null) return credits
      const parent = group.parent_id
      group = groups.find((group) => group.id === parent)
    }
    return rootCredits
  }
  const amount = (credits: string) => {
    const [whole, fraction = ""] = credits.split(".")
    return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
  }
  const inherited = user.group_ids
    .map(inheritedFrom)
    .reduce(
      (highest, next) => (amount(next) > amount(highest) ? next : highest),
      "0"
    )
  return { inherited, effective: inherited }
}

export type Account = {
  version: string
  id: string
  user_id: string
  balance: string
  frozen: string
  available: string
  quota: string
  period_start_at: string
  period_end_at: string
}
export type AccountDetails = {
  account: Account
  user_name: string
  user_email: string
  wallet: WalletInfo
  external_user_id: string
  wallet_available?: string
  wallet_queried_at?: string
  wallet_error?: string
}
export type Entry = {
  id: string
  transaction_id: string | null
  user_id: string
  user_name: string
  user_email: string
  user_avatar_url?: string | null
  category: string
  entry_type: string
  item_name: string
  credit_delta: string
  balance_after: string
  mode: string
  occurred_at: string
  sequence: string
}
export type Transaction = {
  id: string
  user_id: string
  user_name: string
  user_email: string
  user_avatar_url?: string | null
  category: string
  item_name: string
  mode: string
  status: string
  reserve: string
  amount: string | null
  raw_amount: string | null
  error_code: string
  attempts: number
  started_at: string
  session_id?: string
  request_id?: string
  pricing?: Record<string, string>
  usage?: {
    input_tokens?: number
    cached_input_tokens?: number
    output_tokens?: number
    environment_id?: string
    period_id?: string
    from?: string
    until?: string
    duration_seconds?: number
    cpu_millis?: number
    memory_bytes?: number
    pricing_revision?: number
    generated_images?: number
    known: boolean
    stream?: boolean
    result: string
    error_code?: string
    terminal_event?: string
    initial_error_code?: string
    reconciled?: boolean
  }
  entries?: Entry[]
  wallet_records?: {
    biz_id: string
    status: string
    error_code: string
    trace_id: string
  }[]
}
export const cycleNames: Record<string, string> = {
  daily: "pages.billingSettings.quotaRefresh.cycleLabels.daily",
  weekly: "pages.billingSettings.quotaRefresh.cycleLabels.weekly",
  monthly: "pages.billingSettings.quotaRefresh.cycleLabels.monthly",
}
export const stateNames: Record<string, string> = {
  created: "billingUi.created",
  reserved: "billingUi.reserved",
  running: "billingUi.running",
  settling: "billingUi.settling",
  settled: "billingUi.settled",
  released: "billingUi.released",
  rejected: "billingUi.rejected",
  unknown: "billingUi.unknown",
}
export const entryNames: Record<string, string> = {
  charge: "pages.billingDetails.entryTypes.charge",
  grant: "pages.billingDetails.entryTypes.grant",
  reset: "pages.billingDetails.entryTypes.reset",
  refund: "pages.billingDetails.entryTypes.refund",
  adjustment: "pages.billingDetails.entryTypes.adjustment",
}
export type CreditRoundingMode = "half-up" | "ceil" | "floor" | "expand"

export function credits(
  value: string | null | undefined,
  locale = "zh-CN",
  fractionDigits?: number,
  roundingMode: CreditRoundingMode = "half-up"
) {
  if (value == null) return "—"
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match) return value
  const formatter = new Intl.NumberFormat(locale)
  const decimal =
    formatter.formatToParts(1.1).find((part) => part.type === "decimal")
      ?.value ?? "."
  if (fractionDigits !== undefined) {
    const digits = Math.max(0, Math.trunc(fractionDigits))
    const scale = 10n ** BigInt(digits)
    const rawFraction = match[3] ?? ""
    const padded = rawFraction.padEnd(digits + 1, "0")
    let scaled =
      BigInt(match[2]) * scale +
      BigInt(digits > 0 ? padded.slice(0, digits) : "0")
    const discarded = padded
      .slice(digits)
      .split("")
      .some((digit) => digit !== "0")
    const increment =
      (roundingMode === "half-up" && padded[digits] >= "5") ||
      (roundingMode === "expand" && discarded) ||
      (roundingMode === "ceil" && match[1] !== "-" && discarded) ||
      (roundingMode === "floor" && match[1] === "-" && discarded)
    if (increment) scaled += 1n
    const whole = formatter.format(scaled / scale)
    const fraction =
      digits > 0 ? (scaled % scale).toString().padStart(digits, "0") : ""
    return `${match[1]}${whole}${fraction ? decimal + fraction : ""}`
  }
  const fraction = (match[3] ?? "").replace(/0+$/, "")
  return `${match[1]}${formatter.format(BigInt(match[2]))}${fraction ? decimal + fraction : ""}`
}
export const validCredits = (value: string, signed = false) =>
  (signed ? /^-?\d{1,12}(\.\d{1,6})?$/ : /^\d{1,12}(\.\d{1,6})?$/).test(value)
export function dateTime(value?: string, options?: Intl.DateTimeFormatOptions, locale = "zh-CN") {
  return value
    ? new Date(value).toLocaleString(locale, {
        timeZone: "Asia/Shanghai",
        hour12: false,
        ...options,
      })
    : "—"
}
