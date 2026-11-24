/**
 * [INPUT]: 真实活动内容与执行状态。
 * [OUTPUT]: 活动中默认限高 208px 并跟随，关闭摘要导致的批次默认展开仍保持限高与跟随；点开工具后窗口高度为限高加上展开内容，调用记录仍跟在工具后面；刚点开时也不把滚动条拉回底部。光标在记录上滚动时，动的是执行过程滚动条；这条已经到头才继续滚对话。收起后回到限高跟随。历史展开不限高；提供展开高度同步检查，搜索在扩高落地后再定位。
 * [POS]: AssistantMessage 的活动流容器，复用消息流已有的滚动实现；收起时保留上翻位置，原本在末尾才恢复跟随。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useStickToBottom } from 'use-stick-to-bottom'

const LIMIT = 208

function openTools(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('.execution-tool[data-viewport-expanded]')].filter(tool =>
    !tool.parentElement?.closest('.execution-tool[data-viewport-expanded]'),
  )
}

function expandedLength(root: HTMLElement) {
  return openTools(root).reduce((sum, tool) => {
    const content = tool.querySelector(':scope > [data-slot="collapsible-content"]')
    return sum + (content?.getBoundingClientRect().height ?? 0)
  }, 0)
}

export function activityViewportSettled(root: HTMLElement) {
  return Number.parseFloat(getComputedStyle(root).maxHeight) === LIMIT + Math.ceil(expandedLength(root))
}

function wheelDelta(event: WheelEvent, viewport: HTMLElement) {
  if (event.deltaMode === 1) return event.deltaY * 16
  if (event.deltaMode === 2) return event.deltaY * viewport.clientHeight
  return event.deltaY
}

function nestedCanScroll(target: EventTarget | null, viewport: HTMLElement, deltaY: number) {
  let node = target instanceof Element ? target : null
  while (node && node !== viewport) {
    const overflow = getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      if (deltaY < 0 && node.scrollTop > 0) return true
      if (deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true
    }
    node = node.parentElement
  }
  return false
}

export function ActivityViewport({ active, label, children }: { active: boolean; label: string; children: ReactNode }) {
  const { scrollRef, contentRef, stopScroll, scrollToBottom, state } = useStickToBottom({ initial: active ? 'instant' : false, resize: 'instant' })
  const [extra, setExtra] = useState(0)
  const activeRef = useRef(active)
  const extraRef = useRef(0)
  const syncRef = useRef(() => {})
  const holdRef = useRef(0)
  const openedAtEnd = useRef(true)
  const closePosition = useRef<number | 'latest' | undefined>(undefined)
  activeRef.current = active

  const disarm = () => {
    state.isAtBottom = false
    state.escapedFromLock = true
    state.resizeDifference = 0
    state.animation = undefined
  }
  const holdWhileOpen = () => {
    if (holdRef.current) return
    const tick = () => {
      const root = scrollRef.current
      if (!root || !activeRef.current || !openTools(root).length) {
        holdRef.current = 0
        return
      }
      disarm()
      holdRef.current = requestAnimationFrame(tick)
    }
    holdRef.current = requestAnimationFrame(tick)
  }

  syncRef.current = () => {
    const root = scrollRef.current
    if (!root || !activeRef.current) return
    if (!openTools(root).length) {
      if (holdRef.current) cancelAnimationFrame(holdRef.current)
      holdRef.current = 0
      if (!extraRef.current) return
      closePosition.current ??= 'latest'
      extraRef.current = 0
      setExtra(0)
      return
    }
    disarm()
    holdWhileOpen()
    const length = Math.ceil(expandedLength(root))
    if (length === extraRef.current) return
    extraRef.current = length
    setExtra(length)
  }

  // 详情先消失、限高随后才恢复；在新限高下还原阅读位置，而非把尺寸变化当作回到底部。
  useLayoutEffect(() => {
    if (extra !== 0 || !active || closePosition.current === undefined) return
    const top = closePosition.current
    closePosition.current = undefined
    if (top === 'latest') void scrollToBottom('instant')
    else {
      stopScroll()
      state.scrollTop = top
    }
  }, [active, extra, state, stopScroll, scrollToBottom])

  useEffect(() => {
    if (active) return
    if (holdRef.current) cancelAnimationFrame(holdRef.current)
    holdRef.current = 0
    extraRef.current = 0
    closePosition.current = undefined
    setExtra(0)
  }, [active])

  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content || !active) return
    const observer = new ResizeObserver(() => syncRef.current())
    observer.observe(content)
    syncRef.current()
    return () => observer.disconnect()
  }, [active, contentRef])

  useEffect(() => {
    const viewport = scrollRef.current
    if (!viewport) return
    const release = () => {
      if (!activeRef.current) return
      disarm()
      stopScroll()
      holdWhileOpen()
    }
    const onWheel = (event: WheelEvent) => {
      if (!activeRef.current || event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      if (nestedCanScroll(event.target, viewport, event.deltaY)) return
      const delta = wheelDelta(event, viewport)
      const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
      const next = Math.min(max, Math.max(0, viewport.scrollTop + delta))
      if (next !== viewport.scrollTop) {
        event.preventDefault()
        release()
        viewport.scrollTop = next
        return
      }
      const page = viewport.closest('.chat-scroll')
      if (!page) return
      const pageMax = page.scrollHeight - page.clientHeight
      const pageNext = Math.min(pageMax, Math.max(0, page.scrollTop + delta))
      if (pageNext === page.scrollTop) return
      event.preventDefault()
      page.scrollTop = pageNext
    }
    viewport.addEventListener('wheel', onWheel, { passive: false, capture: true })
    viewport.addEventListener('pointerdown', release)
    return () => {
      viewport.removeEventListener('wheel', onWheel, true)
      viewport.removeEventListener('pointerdown', release)
    }
  }, [scrollRef, stopScroll])

  return (
    <div
      ref={scrollRef}
      className="execution-viewport"
      data-active={active || undefined}
      style={active && extra > 0 ? { maxHeight: LIMIT + extra } satisfies CSSProperties : undefined}
      onClickCapture={event => {
        const target = event.target as Element
        const trigger = target.closest('.execution-tool [data-slot="collapsible-trigger"]')
        const root = event.currentTarget
        if (active && trigger) {
          const atEnd = root.scrollHeight - root.clientHeight - root.scrollTop <= 2
          if (!openTools(root).length) openedAtEnd.current = atEnd
          closePosition.current = trigger.getAttribute('aria-expanded') === 'true' && !(openedAtEnd.current && atEnd) ? root.scrollTop : undefined
        }
        if (target.closest('[data-slot="collapsible-trigger"], summary')) {
          disarm()
          stopScroll()
          holdWhileOpen()
        }
        if (!trigger) return
        requestAnimationFrame(() => requestAnimationFrame(() => syncRef.current()))
      }}
      tabIndex={active ? 0 : undefined}
      role={active ? 'region' : undefined}
      aria-label={active ? label : undefined}
    >
      <div ref={contentRef} className="execution-viewport-content">{children}</div>
    </div>
  )
}
