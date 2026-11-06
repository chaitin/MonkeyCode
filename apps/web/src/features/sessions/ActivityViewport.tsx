/**
 * [INPUT]: 真实活动内容与执行状态。
 * [OUTPUT]: 限高并即时跟随的新活动视口；用户手动展开内部详情时暂停跟随，避免抵消展开动画。
 * [POS]: AssistantMessage 的活动流容器，复用消息流已有的滚动实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { type ReactNode } from 'react'
import { useStickToBottom } from 'use-stick-to-bottom'

export function ActivityViewport({ active, label, children }: { active: boolean; label: string; children: ReactNode }) {
  const { scrollRef, contentRef, stopScroll } = useStickToBottom({ initial: active ? 'instant' : false, resize: 'instant' })
  return (
    <div ref={scrollRef} className="execution-viewport" onClickCapture={event => {
      if ((event.target as Element).closest('[data-slot="collapsible-trigger"], summary')) stopScroll()
    }} data-active={active || undefined} tabIndex={active ? 0 : undefined} role={active ? 'region' : undefined} aria-label={active ? label : undefined}>
      <div ref={contentRef} className="execution-viewport-content">{children}</div>
    </div>
  )
}
