/**
 * [INPUT]: 本会话消息、队列和草稿中的引用快照、正文显示节点，以及跳转期间交给临时虚线的范围。
 * [OUTPUT]: 仅在被引用的原文范围绘制细下划线，追加、移除、历史加载与正文重建后同步；跳转范围暂由闪烁虚线绘制，不遮住其熄灭间隔，结束后恢复。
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
        if (!searchRanges(row, location).length) return []
        if (!row.hasAttribute('data-quote-navigation-start')) return selectedSearchRanges(row, location)
        // 目标范围交给临时虚线，重叠的整条引用也不能盖住闪烁的间隔。
        const start = Number(row.dataset.quoteNavigationStart), end = Number(row.dataset.quoteNavigationEnd)
        return [
          { start: location.start, end: Math.min(location.end, start) },
          { start: Math.max(location.start, end), end: location.end },
        ].flatMap(location => selectedSearchRanges(row, location))
      })
      if (!ranges.length) { clear(); highlight = undefined; return }
      highlight = new Highlight(...ranges)
      CSS.highlights.set('message-quotes', highlight)
    }
    const schedule = () => { frame ??= requestAnimationFrame(refresh) }
    const unwatch = watchSearchText(root, schedule)
    const navigation = new MutationObserver(schedule)
    navigation.observe(root, { attributes: true, attributeFilter: ['data-quote-navigation-start', 'data-quote-navigation-end'], subtree: true })
    refresh()
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      unwatch()
      navigation.disconnect()
      clear()
    }
  }, [container, quotes])
  return null
}
