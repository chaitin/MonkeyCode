/**
 * [INPUT]: 原生 details 的 toggle 事件和折叠内容。
 * [OUTPUT]: 跟随浏览器自己的开关，下一帧再做一次高度过渡；不拦截点击。
 * [POS]: 技术详情、执行结果和目录项共用，不依赖会话折叠组件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { type ReactNode, type ToggleEvent } from 'react'

export function revealDetails(event: ToggleEvent<HTMLDetailsElement>) {
  const root = event.currentTarget
  const motion = root.querySelector(':scope > .execution-motion')
  if (!(motion instanceof HTMLElement)) return
  if (!root.open) {
    motion.classList.remove('is-open')
    return
  }
  if (motion.classList.contains('is-open')) return
  motion.getBoundingClientRect()
  requestAnimationFrame(() => {
    if (root.isConnected && root.open) motion.classList.add('is-open')
  })
}

export function MotionBody({ open = false, children }: { open?: boolean; children: ReactNode }) {
  return (
    <div className={open ? 'execution-motion is-open' : 'execution-motion'}>
      <div className="execution-reveal">{children}</div>
    </div>
  )
}
