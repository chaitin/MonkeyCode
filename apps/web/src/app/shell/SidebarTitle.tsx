/**
 * [INPUT]: 依赖侧栏主按钮、同级菜单按钮、标题尺寸与减少动态效果设置。
 * [OUTPUT]: 标题激活 300ms 后沿阅读方向按 40px/s 滚动，首尾各最多 200ms 加减速；失活或卸载时复位。
 * [POS]: 会话与项目共用的行内标题；末尾停在现有渐隐区之前，不改变菜单和提醒占位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import { cn } from '@monkeyai/ui/lib/utils'

const SPEED = 40
const RAMP_SECONDS = 0.2
const HOVER_DELAY = 300

export function SidebarTitle({ children, className }: { children: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const frame = ref.current
    const text = frame?.firstElementChild as HTMLElement | null
    const button = frame?.closest<HTMLElement>('[data-sidebar="menu-button"]') ?? frame?.parentElement
    if (!frame || !text || !button || typeof text.animate !== 'function') return
    const controls = [button, ...Array.from(button.parentElement?.children ?? [])
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element.matches('[data-sidebar="menu-action"]'))]
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let active = false
    let timer: number | undefined
    let animation: Animation | undefined
    let resize: ResizeObserver | undefined
    let lastDistance: number | undefined

    const reset = () => {
      window.clearTimeout(timer)
      resize?.disconnect()
      resize = undefined
      animation?.cancel()
      animation = undefined
      lastDistance = undefined
    }
    const move = () => {
      const style = window.getComputedStyle(frame)
      const sign = style.direction === 'rtl' ? 1 : -1
      const fade = parseFloat(style.getPropertyValue('--sidebar-title-fade')) || 0
      const distance = Math.max(0, text.getBoundingClientRect().width - frame.getBoundingClientRect().width + fade)
      if (distance === lastDistance) return
      lastDistance = distance
      animation?.cancel()
      animation = undefined
      if (!distance) return
      // 只让超出部分增加匀速段，短距离也保留平滑起停。
      const ramp = Math.min(RAMP_SECONDS, distance / (2 * SPEED))
      const rampDistance = SPEED * ramp / 2
      const duration = distance / SPEED + ramp
      const rampOffset = ramp / duration
      animation = text.animate([
        { transform: 'translateX(0px)', offset: 0, easing: 'cubic-bezier(0.333333, 0, 0.666667, 0.333333)' },
        { transform: `translateX(${sign * rampDistance}px)`, offset: rampOffset, easing: 'linear' },
        { transform: `translateX(${sign * (distance - rampDistance)}px)`, offset: 1 - rampOffset, easing: 'cubic-bezier(0.333333, 0.666667, 0.666667, 1)' },
        { transform: `translateX(${sign * distance}px)`, offset: 1 },
      ], { duration: duration * 1000, easing: 'linear', fill: 'forwards' })
    }
    const update = () => {
      const next = !reducedMotion.matches && controls.some(control => control === button
        ? control.matches(':hover, :focus-visible')
        : control.matches(':hover, :focus-visible, [aria-expanded="true"]'))
      if (next === active) return
      active = next
      reset()
      if (!active) return
      timer = window.setTimeout(() => {
        move()
        resize = new ResizeObserver(move)
        resize.observe(frame)
        resize.observe(text)
      }, HOVER_DELAY)
    }
    for (const control of controls) {
      control.addEventListener('mouseenter', update)
      control.addEventListener('mouseleave', update)
      control.addEventListener('focusin', update)
      control.addEventListener('focusout', update)
    }
    const menu = new MutationObserver(update)
    for (const control of controls) menu.observe(control, { attributes: true, attributeFilter: ['aria-expanded'] })
    reducedMotion.addEventListener('change', update)
    update()
    return () => {
      reset()
      menu.disconnect()
      reducedMotion.removeEventListener('change', update)
      for (const control of controls) {
        control.removeEventListener('mouseenter', update)
        control.removeEventListener('mouseleave', update)
        control.removeEventListener('focusin', update)
        control.removeEventListener('focusout', update)
      }
    }
  }, [children])

  return <span ref={ref} className={cn('sidebar-title', className)}><span dir="auto" className="sidebar-title-text">{children}</span></span>
}
