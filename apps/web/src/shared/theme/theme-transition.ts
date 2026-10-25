/**
 * [INPUT]: 依赖点击位置、系统减弱动效，以及调用方在回调里同步提交的主题写入。
 * [OUTPUT]: 从按下的位置用圆形裁切揭开新主题；不支持、减弱动效或已有揭开时立即切换。
 * [POS]: 外观主题的整页过渡；不负责偏好持久化，也不动画系统自动跟随。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { flushSync } from 'react-dom'

type RevealEvent = { clientX: number; clientY: number; detail: number }
type ViewTransitionLike = { finished: Promise<void> }

function axis(value: number, total: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return '50%'
  const ratio = Math.min(1, Math.max(0, value / total))
  return `${Math.round(ratio * 1000) / 10}%`
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

function clearReveal(root: HTMLElement) {
  delete root.dataset.themeVt
  root.style.removeProperty('--theme-vt-origin')
}

/** 指针从点击处长出；键盘激活没有坐标，改从按钮中心长出。 */
export function themeRevealOrigin(target: HTMLElement, event: RevealEvent): string {
  const rect = target.getBoundingClientRect()
  const pointer = event.detail > 0
  const x = pointer ? event.clientX : rect.left + rect.width / 2
  const y = pointer ? event.clientY : rect.top + rect.height / 2
  return `${axis(x, window.innerWidth)} ${axis(y, window.innerHeight)}`
}

/** 新主题从 origin 以圆形铺开。回调必须同步把新主题写进文档，否则截到的仍是旧画面。 */
export function revealTheme(origin: string, apply: () => void) {
  const root = document.documentElement
  const start = document.startViewTransition
  if (root.dataset.themeVt || reducedMotion() || typeof start !== 'function') {
    apply()
    return
  }
  root.style.setProperty('--theme-vt-origin', origin)
  root.dataset.themeVt = 'circle'
  let started = false
  let transition: ViewTransitionLike
  try {
    transition = start.call(document, () => {
      started = true
      flushSync(apply)
    })
  } catch (error) {
    clearReveal(root)
    if (!started) apply()
    else throw error
    return
  }
  if (!transition?.finished) {
    clearReveal(root)
    if (!started) apply()
    return
  }
  transition.finished.finally(() => clearReveal(root))
}
