/**
 * [INPUT]: 依赖分段容器里当前选中项的位置与尺寸。
 * [OUTPUT]: 提供 SlidingTrack 和 useSlidingIndicator，把选中底板的位置写进共享滑板变量。
 * [POS]: 手写分段与思考深度共用；底色页签改用 Base UI Indicator 写同一组变量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useState, type ComponentProps, type CSSProperties } from "react"
import { cn } from "cn"

export const SLIDING_SELECTOR = '[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"]'

export interface SlidingBox {
  left: number
  top: number
  width: number
  height: number
}

export function slidingIndicatorVars(box: SlidingBox): CSSProperties {
  return {
    "--active-tab-left": `${box.left}px`,
    "--active-tab-top": `${box.top}px`,
    "--active-tab-width": `${box.width}px`,
    "--active-tab-height": `${box.height}px`,
  } as CSSProperties
}

function sameBox(previous: SlidingBox | null, next: SlidingBox | null) {
  return previous?.left === next?.left
    && previous?.top === next?.top
    && previous?.width === next?.width
    && previous?.height === next?.height
}

/** 按选中项的真实边框定位。容器必须是定位祖先，滑板才能和按钮对齐。 */
export function useSlidingIndicator(container: HTMLElement | null, selector = SLIDING_SELECTOR) {
  const [box, setBox] = useState<SlidingBox | null>(null)
  useLayoutEffect(() => {
    if (!container) {
      setBox(null)
      return
    }
    const measure = () => {
      const selected = container.querySelector<HTMLElement>(selector)
      const next = selected && selected.offsetWidth > 0
        ? { left: selected.offsetLeft, top: selected.offsetTop, width: selected.offsetWidth, height: selected.offsetHeight }
        : null
      setBox(previous => sameBox(previous, next) ? previous : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    const watch = () => {
      container.querySelectorAll<HTMLElement>(":scope > *").forEach(child => {
        if (!child.hasAttribute("data-sliding-indicator")) observer.observe(child)
      })
    }
    watch()
    const mutations = new MutationObserver(() => {
      watch()
      measure()
    })
    mutations.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-pressed", "aria-selected", "aria-checked", "class"],
    })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [container, selector])
  return box
}

export function SlidingTrack({
  className,
  indicatorClassName,
  selector = SLIDING_SELECTOR,
  children,
  ...props
}: ComponentProps<"div"> & { indicatorClassName?: string; selector?: string }) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const box = useSlidingIndicator(element, selector)
  return (
    <div ref={setElement} className={cn("sliding-track", className)} {...props}>
      {box && (
        <span
          data-sliding-indicator=""
          aria-hidden="true"
          className={cn("sliding-indicator", indicatorClassName)}
          style={slidingIndicatorVars(box)}
        />
      )}
      {children}
    </div>
  )
}
