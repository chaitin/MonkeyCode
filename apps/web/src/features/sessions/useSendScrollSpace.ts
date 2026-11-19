/**
 * [INPUT]: 依赖本机发送的队列身份、转录区间、一次性定位请求与贴底容器的实际几何。
 * [OUTPUT]: 为新发送消息下方预留可被回复逐步填满的空间，使气泡靠上但不贴顶；回执换行不重放滚动，历史导航清除留白。
 * [POS]: 会话转录的发送留白；保留贴底库的跟随与手动退出，不持久化阅读位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useLayoutEffect, useRef } from 'react'
import { useStickToBottomContext } from 'use-stick-to-bottom'
import type { SessionView } from './types'

export function useSendScrollSpace(view: SessionView) {
  const { scrollRef, contentRef } = useStickToBottomContext()
  const currentView = useRef(view)
  currentView.current = view
  const queueId = useRef<string | undefined>(undefined)
  const seenArrival = useRef<string | undefined>(undefined)
  const seenTarget = useRef<SessionView['scrollTarget']>(undefined)
  const basePadding = useRef<number | undefined>(undefined)

  const update = useCallback(() => {
    const scroller = scrollRef.current
    const content = contentRef?.current
    if (!scroller || !content) return
    const padding = parseFloat(getComputedStyle(content).paddingBottom) || 0
    basePadding.current ??= padding
    const id = queueId.current
    const message = id && currentView.current.messages.find(message => message.role === 'user' && (message.queueMessageId === id || message.id === id))
    const ids = id ? [message && message.id, 'submission:' + id, 'submitting:' + id] : []
    const row = ids.map(id => id && content.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)).find(row => row)
    if (!row || !scroller.clientHeight) {
      content.style.removeProperty('padding-bottom')
      return
    }
    const offset = Math.max(48, Math.min(112, scroller.clientHeight * 0.18))
    // 只补足本轮下方缺少的空间；回复增高时等量消耗留白，视口不会逐字往上顶。
    const tail = content.getBoundingClientRect().bottom - padding - row.getBoundingClientRect().top
    const next = Math.max(basePadding.current, scroller.clientHeight - offset - tail)
    if (next > basePadding.current) content.style.paddingBottom = next + 'px'
    else content.style.removeProperty('padding-bottom')
  }, [scrollRef, contentRef])

  useLayoutEffect(() => {
    const arrival = view.messageArrival
    if (arrival && arrival.id !== seenArrival.current) {
      seenArrival.current = arrival.id
      queueId.current = arrival.id
    }
    if (view.scrollTarget && view.scrollTarget !== seenTarget.current) {
      seenTarget.current = view.scrollTarget
      if (view.scrollTarget.messageId !== null || !arrival) queueId.current = undefined
    }
    if (view.newerCursor !== null) queueId.current = undefined
    update()
  })

  useLayoutEffect(() => {
    const content = contentRef?.current
    const scroller = scrollRef.current
    if (!content || !scroller) return
    // 图片加载、过程折叠和输入框收缩不一定伴随转录重渲染。
    const observer = new ResizeObserver(update)
    observer.observe(content)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [scrollRef, contentRef, update])
}
