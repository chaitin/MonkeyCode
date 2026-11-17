/**
 * [INPUT]: 依赖边界传入的未知引用数据。
 * [OUTPUT]: 定义单条同会话引用快照与跨实现一致的预算、形状校验。
 * [POS]: 引用不包含附件、思考或工具；selection 使用渲染正文折叠空白后的 UTF-16 偏移。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const MAX_MESSAGE_QUOTE_CHARS = 64_000

export interface MessageQuote {
  sessionId: string
  messageId: string
  role: 'user' | 'assistant'
  at: number
  text: string
  selection?: { start: number; end: number }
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
