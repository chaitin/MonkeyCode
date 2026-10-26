/**
 * [INPUT]: 同一生成步骤里的图片卡片和可访问名称。
 * [OUTPUT]: 横排展示这些图片；一排放不下时，滚轮一次翻过一张，翻到头才把滚动交回对话。
 * [POS]: AssistantMessage 的图片排，不识别工具结果，不打开预览。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { imageRowStep } from './image-row'

export function GeneratedImageRow({ label, children }: { label: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => {
    const el = row.current
    if (!el) return
    let lockedUntil = 0
    const mark = () => {
      const next = el.scrollWidth > el.clientWidth + 1
      el.toggleAttribute('data-overflow', next)
      setOverflow(next)
    }
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      const starts = [...el.children].flatMap(child => child instanceof HTMLElement ? [child.offsetLeft] : [])
      const target = imageRowStep(el.scrollLeft, starts, event.deltaY)
      if (target === undefined) return
      event.preventDefault()
      if (performance.now() < lockedUntil) return
      lockedUntil = performance.now() + 320
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollTo({ left: target, behavior: reduce ? 'auto' : 'smooth' })
    }
    mark()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(mark)
    observer?.observe(el)
    for (const child of el.children) observer?.observe(child)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer?.disconnect()
      el.removeEventListener('wheel', onWheel)
    }
  }, [children])
  return <div ref={row} className="message-generated-images" role="region" aria-label={label} tabIndex={overflow ? 0 : undefined} onKeyDown={event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const el = row.current
    if (!el || event.target !== el) return
    const starts = [...el.children].flatMap(child => child instanceof HTMLElement ? [child.offsetLeft] : [])
    const target = imageRowStep(el.scrollLeft, starts, event.key === 'ArrowRight' ? 1 : -1)
    if (target === undefined) return
    event.preventDefault()
    el.scrollTo({ left: target, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }}>{children}</div>
}
