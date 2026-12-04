const cacheKey = "monkeyai.web.balance"

export function readBalance(data: unknown, user: string) {
  if (!data || typeof data !== "object") return null
  const { user_id, balance, quota, period_end_at } = data as Record<
    string,
    unknown
  >
  if (
    user_id !== user ||
    typeof balance !== "string" ||
    !/^-?[0-9]+(?:[.][0-9]{1,6})?$/.test(balance) ||
    typeof quota !== "string" ||
    !/^[0-9]+(?:[.][0-9]{1,6})?$/.test(quota) ||
    (period_end_at != null &&
      (typeof period_end_at !== "string" ||
        !Number.isFinite(Date.parse(period_end_at))))
  )
    return null
  return {
    user_id: user,
    balance,
    quota,
    period_end_at: period_end_at ?? undefined,
  }
}

type Balance = NonNullable<ReturnType<typeof readBalance>>

export function lastBalance(user: string) {
  try {
    const saved = sessionStorage.getItem(cacheKey)
    return saved ? readBalance(JSON.parse(saved), user) : null
  } catch {
    return null
  }
}

export function rememberBalance(balance: Balance | null) {
  try {
    if (balance) sessionStorage.setItem(cacheKey, JSON.stringify(balance))
    else sessionStorage.removeItem(cacheKey)
  } catch {
    /* 存储不可用时仍显示本次请求结果。 */
  }
}
