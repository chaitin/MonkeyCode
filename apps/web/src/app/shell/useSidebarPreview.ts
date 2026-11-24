import { useEffect, useRef, useState, type PointerEvent } from 'react'

/** 仅桌面窄栏的空白处触发预览；经过按钮或移出时撤销尚未完成的悬停。 */
export function useSidebarPreview(enabled: boolean) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const cancel = () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }
  const close = () => { cancel(); setOpen(false) }
  useEffect(() => {
    if (!enabled) { close(); return }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', close)
    return () => {
      cancel()
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', close)
    }
  }, [enabled])

  const checkBlank = (event: PointerEvent<HTMLDivElement>) => {
    if (open) return
    const target = event.target
    if (event.pointerType !== 'mouse' || event.buttons || !(target instanceof Element) ||
        !event.currentTarget.contains(target) || target.closest('button, a, input, [role="button"]')) {
      cancel(); return
    }
    if (timer.current === undefined) timer.current = window.setTimeout(() => {
      timer.current = undefined
      setOpen(true)
    }, 180)
  }
  return {
    previewOpen: enabled && open,
    pointerHandlers: enabled ? {
      onPointerMove: checkBlank, onPointerDown: cancel, onPointerLeave: close, onPointerCancel: close,
    } : {},
  }
}
