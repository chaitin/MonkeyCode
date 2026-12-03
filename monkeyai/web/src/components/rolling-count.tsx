import { useLayoutEffect, useMemo, useRef } from "react"
import { statCountScale } from "@/lib/statistics"

export function RollingCount({
  value,
  locale,
}: {
  value?: number
  locale: string
}) {
  const current = useRef(0)
  const digits = useRef<HTMLSpanElement>(null)
  const unit = useRef<HTMLSpanElement>(null)
  const format = useMemo(
    () => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    [locale]
  )

  useLayoutEffect(() => {
    if (value === undefined || !digits.current || !unit.current) {
      current.current = 0
      return
    }
    const target = value,
      from = current.current
    const numberNode = digits.current,
      unitNode = unit.current
    const scale = statCountScale(target || from)
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
    let frame = 0
    let last = ""
    const paint = (n: number) => {
      current.current = n
      const text = format.format(n / scale.divisor)
      if (text !== last) {
        numberNode.textContent = text
        last = text
      }
    }
    unitNode.textContent = scale.unit
    const settle = () => {
      cancelAnimationFrame(frame)
      paint(target)
      if (!target) unitNode.textContent = ""
    }
    if (from === target || reduced.matches) {
      settle()
      return
    }
    // Reserve the wider endpoint so the suffix stays in place while digits change.
    const width = Math.max(
      format.format(from / scale.divisor).length,
      format.format(target / scale.divisor).length
    )
    numberNode.style.minWidth = width + "ch"
    const finish = () => {
      settle()
      numberNode.style.minWidth = ""
    }
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 360))
      if (t === 1) {
        finish()
        return
      }
      paint(Math.round(from + (target - from) * t * (2 - t)))
      frame = requestAnimationFrame(tick)
    }
    tick(start)
    const onChange = () => {
      if (reduced.matches) finish()
    }
    reduced.addEventListener("change", onChange)
    return () => {
      cancelAnimationFrame(frame)
      numberNode.style.minWidth = ""
      reduced.removeEventListener("change", onChange)
    }
  }, [value, format])
  if (value === undefined) return <>—</>
  return (
    <span className="inline-flex items-baseline whitespace-nowrap tabular-nums">
      <span className="sr-only">{value.toLocaleString(locale)}</span>
      <span aria-hidden="true" className="text-end" ref={digits} />
      <span aria-hidden="true" ref={unit} />
    </span>
  )
}
