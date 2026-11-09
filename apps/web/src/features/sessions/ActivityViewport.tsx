/**
 * [INPUT]: 真实活动内容与执行状态。
 * [OUTPUT]: 活动中默认限高并跟随；点开工具后取消限高，记录完整铺在对话里，不另做滚动条，也不自动滚动对话窗口；收起全部工具后回到限高跟随。历史展开不限高。
 * [POS]: AssistantMessage 的活动流容器，复用消息流已有的滚动实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useStickToBottom } from 'use-stick-to-bottom'

function openTools(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('.execution-tool')].filter(tool =>
    tool.querySelector(':scope > [data-slot="collapsible-trigger"][aria-expanded="true"]'),
  )
}

export function ActivityViewport({ active, label, children }: { active: boolean; label: string; children: ReactNode }) {
  const { scrollRef, contentRef, stopScroll, scrollToBottom } = useStickToBottom({ initial: active ? 'instant' : false, resize: 'instant' })
  const [released, setReleased] = useState(false)
  const activeRef = useRef(active)
  activeRef.current = active

  const restore = () => {
    setReleased(false)
    if (activeRef.current) void scrollToBottom()
  }
  const sync = () => {
    const root = scrollRef.current
    if (!root || !activeRef.current) return
    if (!openTools(root).length) restore()
    else {
      stopScroll()
      setReleased(true)
    }
  }

  useEffect(() => {
    if (!active) setReleased(false)
  }, [active])

  return (
    <div
      ref={scrollRef}
      className="execution-viewport"
      data-active={active || undefined}
      data-released={released || undefined}
      onClickCapture={event => {
        const target = event.target as Element
        if (target.closest('[data-slot="collapsible-trigger"], summary')) stopScroll()
        const trigger = target.closest<HTMLElement>('.execution-tool [data-slot="collapsible-trigger"]')
        if (!trigger || trigger.hasAttribute('disabled')) return
        if (trigger.getAttribute('aria-expanded') !== 'true') {
          stopScroll()
          setReleased(true)
        }
        requestAnimationFrame(() => requestAnimationFrame(sync))
      }}
      tabIndex={active ? 0 : undefined}
      role={active ? 'region' : undefined}
      aria-label={active ? label : undefined}
    >
      <div ref={contentRef} className="execution-viewport-content">{children}</div>
    </div>
  )
}
