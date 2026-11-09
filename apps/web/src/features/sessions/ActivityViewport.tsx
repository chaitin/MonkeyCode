/**
 * [INPUT]: 真实活动内容与执行状态。
 * [OUTPUT]: 活动中默认限高并跟随；点开工具后放开限高并停在打开后的高度，已打开记录变长时只跟着该记录增高，新步骤不撑高也不拽动阅读位置；收起全部工具后回到限高跟随。历史展开不限高。
 * [POS]: AssistantMessage 的活动流容器，复用消息流已有的滚动实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useStickToBottom } from 'use-stick-to-bottom'

const REVEAL_MS = 280

function openTools(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('.execution-tool')].filter(tool =>
    tool.querySelector(':scope > [data-slot="collapsible-trigger"][aria-expanded="true"]'),
  )
}

export function ActivityViewport({ active, label, children }: { active: boolean; label: string; children: ReactNode }) {
  const { scrollRef, contentRef, stopScroll, scrollToBottom } = useStickToBottom({ initial: active ? 'instant' : false, resize: 'instant' })
  const [released, setReleased] = useState(false)
  const [lockedHeight, setLockedHeight] = useState<number | null>(null)
  const lockedRef = useRef<number | null>(null)
  const detailsRef = useRef(new Map<Element, number>())
  const timerRef = useRef(0)
  const frameRef = useRef(0)
  const activeRef = useRef(active)
  activeRef.current = active

  const restore = () => {
    window.clearTimeout(timerRef.current)
    cancelAnimationFrame(frameRef.current)
    lockedRef.current = null
    detailsRef.current.clear()
    setReleased(false)
    setLockedHeight(null)
    if (activeRef.current) void scrollToBottom()
  }

  const settle = () => {
    const root = scrollRef.current
    const content = contentRef.current
    if (!root || !content || !activeRef.current) return
    const tools = openTools(root)
    if (!tools.length) {
      restore()
      return
    }
    stopScroll()
    setReleased(true)
    setLockedHeight(null)
    lockedRef.current = null
    window.clearTimeout(timerRef.current)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    timerRef.current = window.setTimeout(() => {
      frameRef.current = requestAnimationFrame(() => {
        if (!contentRef.current || !scrollRef.current || !openTools(scrollRef.current).length) return
        const details = new Map<Element, number>()
        for (const tool of openTools(scrollRef.current)) {
          const detail = tool.querySelector(':scope > [data-slot="collapsible-content"] .execution-tool-details')
          if (detail) details.set(detail, detail.getBoundingClientRect().height)
        }
        detailsRef.current = details
        lockedRef.current = Math.max(208, Math.ceil(contentRef.current.scrollHeight))
        setLockedHeight(lockedRef.current)
      })
    }, reduced ? 0 : REVEAL_MS)
  }

  useEffect(() => {
    if (!active) restore()
  }, [active])
  useEffect(() => () => {
    window.clearTimeout(timerRef.current)
    cancelAnimationFrame(frameRef.current)
  }, [])
  useEffect(() => {
    if (!active || lockedHeight == null) return
    const observer = new ResizeObserver(entries => {
      if (lockedRef.current == null) return
      let delta = 0
      for (const entry of entries) {
        if (!detailsRef.current.has(entry.target)) continue
        const next = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        const previous = detailsRef.current.get(entry.target) ?? next
        delta += next - previous
        detailsRef.current.set(entry.target, next)
      }
      if (Math.abs(delta) < 0.5) return
      lockedRef.current += delta
      setLockedHeight(lockedRef.current)
    })
    for (const detail of detailsRef.current.keys()) observer.observe(detail)
    return () => observer.disconnect()
  }, [active, lockedHeight])

  return (
    <div
      ref={scrollRef}
      className="execution-viewport"
      data-active={active || undefined}
      data-released={released || undefined}
      style={lockedHeight == null ? undefined : { height: lockedHeight } satisfies CSSProperties}
      onClickCapture={event => {
        const target = event.target as Element
        if (target.closest('[data-slot="collapsible-trigger"], summary')) stopScroll()
        const trigger = target.closest<HTMLElement>('.execution-tool [data-slot="collapsible-trigger"]')
        if (!trigger || trigger.hasAttribute('disabled')) return
        if (trigger.getAttribute('aria-expanded') !== 'true') {
          stopScroll()
          setReleased(true)
          setLockedHeight(null)
          lockedRef.current = null
        }
        requestAnimationFrame(() => requestAnimationFrame(settle))
      }}
      tabIndex={active ? 0 : undefined}
      role={active ? 'region' : undefined}
      aria-label={active ? label : undefined}
    >
      <div ref={contentRef} className="execution-viewport-content">{children}</div>
    </div>
  )
}
