/**
 * [INPUT]: 本会话消息、队列和草稿中的引用快照，以及正文显示节点。
 * [OUTPUT]: 仅在被引用的原文范围绘制细下划线，追加、移除、历史加载与正文重建后同步。
 * [POS]: 引用原文的只读标记；复用规范化偏移，不拆写正文或占用浏览器选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useSyncExternalStore, type RefObject } from 'react'
import { messageQuotes, type MessageQuote, type QueuedMessage, type StoredMessage } from '@monkeyai/protocol'
import { peekDraft, subscribeDrafts } from './drafts'
import { normalizeSearchText, searchRanges, selectedSearchRanges, visibleMessageText, watchSearchText } from './conversation-search-text'

export function MessageQuoteUnderlines({ container, sessionId, messages, draftKey, queuedMessages }: {
  container: RefObject<HTMLElement | null>
  sessionId: string
  messages: readonly StoredMessage[]
  draftKey?: string
  queuedMessages?: readonly QueuedMessage[]
}) {
  const draft = useSyncExternalStore(subscribeDrafts, () => draftKey ? peekDraft(draftKey) : undefined)
  const draftQuote = draft?.quote, draftQuotes = draft?.quotes
  const quotes = useMemo(() => {
    const unique = new Map<string, MessageQuote>()
    for (const quote of [...messages.flatMap(messageQuotes), ...(queuedMessages ?? []).flatMap(messageQuotes), ...messageQuotes({ quote: draftQuote, quotes: draftQuotes })]) {
      if (quote.sessionId !== sessionId) continue
      unique.set(JSON.stringify([quote.messageId, quote.selection, quote.text]), quote)
    }
    return [...unique.values()]
  }, [sessionId, messages, queuedMessages, draftQuote, draftQuotes])

  useEffect(() => {
    const root = container.current
    if (!root || !quotes.length || typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight !== 'function') return
    let highlight: Highlight | undefined
    let frame: number | undefined
    const clear = () => {
      if (highlight && CSS.highlights.get('message-quotes') === highlight) CSS.highlights.delete('message-quotes')
    }
    const refresh = () => {
      frame = undefined
      const rows = new Map([...root.querySelectorAll<HTMLElement>('[data-message-id]')].map(row => [row.dataset.messageId, row]))
      const ranges = quotes.flatMap(quote => {
        const row = rows.get(quote.messageId)
        if (!row) return []
        const text = quote.selection ? quote.text : normalizeSearchText(visibleMessageText(quote.text, quote.role))
        const location = { query: text, start: quote.selection?.start ?? 0, end: quote.selection?.end ?? text.length }
        return searchRanges(row, location).length ? selectedSearchRanges(row, location) : []
      })
      if (!ranges.length) { clear(); highlight = undefined; return }
      highlight = new Highlight(...ranges)
      CSS.highlights.set('message-quotes', highlight)
    }
    const unwatch = watchSearchText(root, () => { frame ??= requestAnimationFrame(refresh) })
    refresh()
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      unwatch()
      clear()
    }
  }, [container, quotes])
  return null
}
