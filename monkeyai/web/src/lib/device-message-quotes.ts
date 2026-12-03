export type MessageQuote = {
  sessionId: string
  messageId: string
  role: "user" | "assistant"
  at: number
  text: string
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
export type ChatReference =
  | { kind: "quote"; title: string; source?: MessageQuote; excerpt: boolean }
  | { kind: "canvas"; title: string }

export function messageQuoteParts(m: Record<string, unknown>): ChatReference[] {
  const values = Array.isArray(m.quotes) ? m.quotes : m.quote ? [m.quote] : []
  return values.filter(record).map(q => {
    const title = (typeof q.text === "string" && q.text) || "消息引用"
    const source: MessageQuote | undefined = typeof q.sessionId === "string" && typeof q.messageId === "string" &&
      (q.role === "user" || q.role === "assistant") && typeof q.at === "number"
        ? { sessionId: q.sessionId, messageId: q.messageId, role: q.role, at: q.at, text: title }
        : undefined
    return { kind: "quote", title, source, excerpt: !!q.selection }
  })
}

export function canvasParts(nodes: unknown[], represented: ReadonlySet<string>): ChatReference[] {
  return nodes.filter(record).flatMap(n => typeof n.id === "string" && represented.has(n.id) ? [] : [
    { kind: "canvas", title: (typeof n.title === "string" && n.title) || "画布节点" },
  ])
}
const validId = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  Array.from(v).length <= 256 &&
  !/\p{Cc}/u.test(v)

export function deviceQuoteLimit(handshake: unknown) {
  const caps = record(handshake) && handshake.agentCapabilities
  const meta = record(caps) && caps._meta
  const support = record(meta) && meta.messageQuotes
  return record(support) && support.version === 1
    ? support.multiple === true
      ? 16
      : 1
    : 0
}
export function validQuotes(
  value: unknown,
  session: string
): value is MessageQuote[] {
  let total = 0
  return (
    Array.isArray(value) &&
    value.length <= 16 &&
    value.every((q) => {
      if (
        !record(q) ||
        !validId(q.sessionId) ||
        q.sessionId !== session ||
        !validId(q.messageId) ||
        (q.role !== "assistant" && q.role !== "user") ||
        typeof q.at !== "number" ||
        !Number.isSafeInteger(q.at) ||
        q.at < 0 ||
        typeof q.text !== "string" ||
        !q.text.trim() ||
        Object.keys(q).some(
          (k) => !["sessionId", "messageId", "role", "at", "text"].includes(k)
        )
      )
        return false
      total += Array.from(q.text).length
      return total <= 64000
    })
  )
}
export function appendQuote(
  prior: MessageQuote[],
  quote: MessageQuote,
  session: string,
  limit: number
) {
  if (
    prior.some(
      (q) => q.sessionId === quote.sessionId && q.messageId === quote.messageId
    )
  )
    return prior
  const next = [...prior, quote]
  if (next.length > limit)
    throw new Error(
      limit === 1
        ? "当前设备一次只支持一条引用，请先移除已有引用。"
        : "最多可引用 16 条消息。"
    )
  if (!validQuotes(next, session))
    throw new Error("引用无效或超过 64000 字，请减少引用内容。")
  return next
}
export function sourceText(
  role: "user" | "assistant",
  parts: Record<string, unknown>[]
) {
  return parts
    .flatMap((p) => {
      if (p.type !== "text" || typeof p.text !== "string") return []
      if (role !== "user") return [p.text]
      if (/^(已选择设计风格|Selected design style)/.test(p.text.trimStart()))
        return []
      return [
        p.text.split(
          /\n\n(?:本次设计偏好：|设计偏好：|Design preferences: )/,
          1
        )[0],
      ]
    })
    .join("\n\n")
}
export function quoteFromMessage(
  sessionId: string,
  m: Record<string, unknown>,
  parts: Record<string, unknown>[]
): MessageQuote | undefined {
  if (
    typeof m.id !== "string" ||
    typeof m.at !== "number" ||
    !Number.isSafeInteger(m.at) ||
    m.at < 0 ||
    (m.role !== "user" && m.role !== "assistant")
  )
    return
  const text = sourceText(m.role, parts).trim()
  return text
    ? { sessionId, messageId: m.id, role: m.role, at: m.at, text }
    : undefined
}
