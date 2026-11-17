/**
 * [INPUT]: 依赖边界传入的未知引用数据。
 * [OUTPUT]: 定义同会话多段引用快照与跨实现一致的数量、总预算和形状校验，兼容旧单条快照。
 * [POS]: 引用不包含附件、思考或工具；selection 使用渲染正文折叠空白后的 UTF-16 偏移。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const MAX_MESSAGE_QUOTE_CHARS = 64_000
export const MAX_MESSAGE_QUOTES = 16

export interface MessageQuote {
  sessionId: string
  messageId: string
  role: 'user' | 'assistant'
  at: number
  text: string
  selection?: { start: number; end: number }
}

export interface MessageQuoteFields {
  quote?: MessageQuote
  quotes?: MessageQuote[]
}

export function messageQuotes(value?: { quote?: MessageQuote | null; quotes?: readonly MessageQuote[] } | null): readonly MessageQuote[] {
  return value?.quotes ?? (value?.quote ? [value.quote] : [])
}

export function messageQuoteFields(quotes: readonly MessageQuote[]): MessageQuoteFields {
  return quotes.length === 1 ? { quote: quotes[0] } : quotes.length ? { quotes: [...quotes] } : {}
}

export function withMessageQuotes<T extends MessageQuoteFields>(value: T, quotes: readonly MessageQuote[]): T {
  const next = { ...value }
  delete next.quote
  delete next.quotes
  return Object.assign(next, messageQuoteFields(quotes))
}

export function isMessageQuotes(value: unknown): value is MessageQuote[] {
  return Array.isArray(value) && value.length <= MAX_MESSAGE_QUOTES
    && value.every(isMessageQuote)
    && value.every(quote => quote.sessionId === value[0].sessionId)
    && value.reduce((total, quote) => total + Array.from(quote.text).length, 0) <= MAX_MESSAGE_QUOTE_CHARS
}

export function isMessageQuote(value: unknown): value is MessageQuote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const quote = value as MessageQuote
  const id = (value: unknown) => typeof value === 'string' && value.length > 0 && Array.from(value).length <= 256 && !/\p{Cc}/u.test(value)
  return id(quote.sessionId) && id(quote.messageId) && ['user', 'assistant'].includes(quote.role)
    && Number.isSafeInteger(quote.at) && quote.at >= 0
    && typeof quote.text === 'string' && Boolean(quote.text.trim()) && Array.from(quote.text).length <= MAX_MESSAGE_QUOTE_CHARS
    && (quote.selection === undefined || Boolean(quote.selection && typeof quote.selection === 'object'
      && Number.isSafeInteger(quote.selection.start) && Number.isSafeInteger(quote.selection.end)
      && quote.selection.start >= 0 && quote.selection.end > quote.selection.start))
}
