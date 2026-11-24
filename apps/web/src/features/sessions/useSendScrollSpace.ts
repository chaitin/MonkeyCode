/**
 * [INPUT]: 依赖本机发送的队列身份、转录区间、一次性定位请求与贴底容器的实际几何。
 * [OUTPUT]: 按新发消息的位置设置对话最小高度，回复和工具开合共用预留空间；回执不重放滚动，历史导航清除留白。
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
  const memory = view.readingMemory?.sessionId === view.id ? view.readingMemory : undefined
  const queueId = useRef(memory?.sendSpaceId)
  const seenArrival = useRef<string | undefined>(undefined)
  const seenTarget = useRef<SessionView['scrollTarget']>(undefined)
  const basePadding = useRef<number | undefined>(undefined)

  const update = useCallback(() => {
    const scroller = scrollRef.current
    const content = contentRef?.current
    if (!scroller || !content) return
    basePadding.current ??= parseFloat(getComputedStyle(content).paddingBottom) || 0
    const id = queueId.current
    const message = id && currentView.current.messages.find(message => message.role === 'user' && (message.queueMessageId === id || message.id === id))
    const ids = id ? [message && message.id, 'submission:' + id, 'submitting:' + id] : []
    const row = ids.map(id => id && content.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)).find(row => row)
    const end = content.lastElementChild
    if (!row || !end || !scroller.clientHeight) {
      content.style.removeProperty('min-height')
      content.style.removeProperty('padding-bottom')
      return
    }
    const offset = Math.max(48, Math.min(112, scroller.clientHeight * 0.18))
    // 收起工具的同一次布局就必须保住发送位置，等观察器补 padding 时滚动范围已经被夹短。
    const rowTop = row.getBoundingClientRect().top
    const space = scroller.clientHeight - offset
    const padding = space - (end.getBoundingClientRect().top - rowTop)
    content.style.minHeight = rowTop - content.getBoundingClientRect().top + space + 'px'
    if (padding > basePadding.current) content.style.paddingBottom = padding + 'px'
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
    // 只复用发送留白的身份；初始定位仍走最新页，不保存 scrollTop，也不重新请求气泡入场。
    if (memory) memory.sendSpaceId = queueId.current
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
