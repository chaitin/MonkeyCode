/**
 * [INPUT]: 真实活动内容、执行状态，以及系统减少动态效果偏好。
 * [OUTPUT]: 限高并自动跟随的新活动视口；用户上翻时暂停跟随，历史展开后完整呈现。
 * [POS]: AssistantMessage 的活动流容器，复用消息流已有的滚动实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import { useStickToBottom } from 'use-stick-to-bottom'

const motionQuery = '(prefers-reduced-motion: reduce)'
const subscribeMotion = (notify: () => void) => {
  const query = window.matchMedia(motionQuery)
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}
const reducedMotion = () => window.matchMedia(motionQuery).matches

export function ActivityViewport({ active, label, children }: { active: boolean; label: string; children: ReactNode }) {
  const reduce = useSyncExternalStore(subscribeMotion, reducedMotion, () => true)
  const { scrollRef, contentRef } = useStickToBottom({ initial: active ? 'instant' : false, resize: active && !reduce ? 'smooth' : 'instant' })
  return (
    <div ref={scrollRef} className="execution-viewport" data-active={active || undefined} tabIndex={active ? 0 : undefined} role={active ? 'region' : undefined} aria-label={active ? label : undefined}>
      <div ref={contentRef} className="execution-viewport-content">{children}</div>
    </div>
  )
}
