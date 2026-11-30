/**
 * [INPUT]: 接收画布内指针坐标、菜单操作和本地化的读屏名称。
 * [OUTPUT]: 提供按实际宽高定位的画布操作菜单。
 * [POS]: 菜单使用画布物理坐标，随窗口尺寸、可用操作和译文宽度重新定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react'

export function CanvasActionMenu({ left, top, label, className, children }: {
  left: number; top: number; label: string; className: string; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current
    const viewport = menu?.parentElement
    if (!menu || !viewport) return
    const position = () => {
      const margin = 8
      menu.style.left = Math.max(margin, Math.min(left, viewport.clientWidth - menu.offsetWidth - margin)) + 'px'
      menu.style.top = Math.max(margin, Math.min(top, viewport.clientHeight - menu.offsetHeight - margin)) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(menu)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [left, top])
  return <div ref={ref} className={className} role="menu" aria-label={label} onPointerDown={event => event.stopPropagation()}>
    {children}
  </div>
}
