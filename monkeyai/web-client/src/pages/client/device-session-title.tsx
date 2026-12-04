import { useEffect, useRef } from "react"
import "./device-session-title.css"

const delayMs = 300
const pixelsPerSecond = 40

export function DeviceSessionTitle({ title }: { title: string }) {
  const frame = useRef<HTMLSpanElement>(null)
  const label = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const clip = frame.current
    const text = label.current
    const button = clip?.closest("button")
    const row = button?.closest(".dw-session-row")
    const menu = row?.querySelector(".dw-item-action")
    if (!clip || !text || !button || !row || !menu) return

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    let active = false
    let timer: number | undefined
    let animation: Animation | undefined
    let lastDistance: number | undefined

    function move() {
      if (!active || !clip || !text) return
      const fade =
        parseFloat(
          getComputedStyle(clip).getPropertyValue("--dw-title-fade")
        ) || 0
      const distance = Math.max(
        0,
        text.getBoundingClientRect().width -
          clip.getBoundingClientRect().width +
          fade
      )
      if (distance === lastDistance) return
      lastDistance = distance
      animation?.cancel()
      if (!distance) return

      // 与客户端一样，长标题只延长匀速段，不拉长起停时间。
      const ramp = Math.min(0.2, distance / (2 * pixelsPerSecond))
      const duration = distance / pixelsPerSecond + ramp
      const edge = (pixelsPerSecond * ramp) / 2
      const shift = (px: number) => `translateX(${-px}px)`
      animation = text.animate(
        [
          {
            transform: shift(0),
            offset: 0,
            easing: "cubic-bezier(.333333,0,.666667,.333333)",
          },
          { transform: shift(edge), offset: ramp / duration },
          {
            transform: shift(distance - edge),
            offset: 1 - ramp / duration,
            easing: "cubic-bezier(.333333,.666667,.666667,1)",
          },
          { transform: shift(distance), offset: 1 },
        ],
        { duration: duration * 1000, fill: "forwards" }
      )
    }
    const resize = new ResizeObserver(move)
    function reset() {
      window.clearTimeout(timer)
      resize.disconnect()
      animation?.cancel()
      lastDistance = undefined
    }
    const update = () => {
      const next =
        !motion.matches &&
        (row.matches(":hover") ||
          !!row.querySelector(":focus-visible") ||
          menu.getAttribute("aria-expanded") === "true")
      if (next === active) return
      active = next
      reset()
      if (active)
        timer = window.setTimeout(() => {
          move()
          resize.observe(clip)
          resize.observe(text)
        }, delayMs)
    }
    const syncMotion = () => {
      if (motion.matches) button.title = title
      else button.removeAttribute("title")
      update()
    }
    const events = ["mouseenter", "mouseleave", "focusin", "focusout"]
    for (const event of events) row.addEventListener(event, update)
    const menuState = new MutationObserver(update)
    menuState.observe(menu, {
      attributes: true,
      attributeFilter: ["aria-expanded"],
    })
    motion.addEventListener("change", syncMotion)
    syncMotion()
    return () => {
      reset()
      menuState.disconnect()
      motion.removeEventListener("change", syncMotion)
      for (const event of events) row.removeEventListener(event, update)
    }
  }, [title])

  return (
    <span className="dw-session-title" ref={frame}>
      <span ref={label}>{title}</span>
    </span>
  )
}
