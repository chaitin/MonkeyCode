/**
 * [INPUT]: 读取窗口数字格式和时分分段值，通过 shared/i18n 解析键入或粘贴的数字。
 * [OUTPUT]: 提供 ScheduleClockSegment 和协议使用的 twoDigits。
 * [POS]: 计划编辑器用两个分段调整时刻，提交固定的 24 小时制时间。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { normalizeNumericInput } from '@/shared/i18n/numeric-input'

export const twoDigits = (n: number) => String(n).padStart(2, '0')

export function ScheduleClockSegment({ id, label, value, max, digits, unit, input, previous, next, onChange, onPasteClock }: {
  id?: string; label: string; value: number; max: number; input: RefObject<HTMLInputElement | null>
  digits: readonly string[]; unit: Intl.NumberFormat
  previous?: RefObject<HTMLInputElement | null>; next?: RefObject<HTMLInputElement | null>
  onChange: (n: number) => void; onPasteClock: (clock: string) => void
}) {
  const [prefix, setPrefix] = useState<string | null>(null)
  const drag = useRef<{ id: number; x: number; value: number } | null>(null)
  const formatted = twoDigits(value)
  useLayoutEffect(() => {
    if (document.activeElement !== input.current) return
    if (prefix === null) input.current?.select()
    else input.current?.setSelectionRange(prefix.length, prefix.length)
  }, [prefix, value, input])

  const adjust = (n: number) => {
    setPrefix(null)
    onChange(Math.max(0, Math.min(max, n)))
  }
  return <span className="schedule-clock-segment">
    <input id={id} ref={input} type="text" role="spinbutton" inputMode="numeric" autoComplete="off" maxLength={2}
      aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={unit.format(value)}
      value={prefix ?? formatted.split('').map(digit => digits[Number(digit)]).join('')} onFocus={e => e.currentTarget.select()} onBlur={() => setPrefix(null)}
      onChange={e => {
        const text = normalizeNumericInput(e.target.value)
        if (text === '') { setPrefix(''); onChange(0); return }
        if (!/^[0-9]{1,2}$/.test(text) || +text > max) { setPrefix(null); e.target.select(); return }
        onChange(+text)
        if (text.length === 1 && +text * 10 <= max) setPrefix(e.target.value)
        else { setPrefix(null); e.target.select(); next?.current?.focus() }
      }}
      onPaste={e => {
        const clock = /^([0-9]{1,2}):?([0-9]{2})$/.exec(normalizeNumericInput(e.clipboardData.getData('text')).trim())
        if (!clock) return
        e.preventDefault()
        if (+clock[1]! < 24 && +clock[2]! < 60) { setPrefix(null); onPasteClock(twoDigits(+clock[1]!) + ':' + clock[2]) }
      }}
      onKeyDown={e => {
        if (e.altKey || e.metaKey || e.ctrlKey) return
        switch (e.key) {
          case 'ArrowUp': adjust(value + (e.shiftKey ? 10 : 1)); break
          case 'ArrowDown': adjust(value - (e.shiftKey ? 10 : 1)); break
          case 'PageUp': adjust(value + 10); break
          case 'PageDown': adjust(value - 10); break
          case 'Home': adjust(0); break
          case 'End': adjust(max); break
          case 'ArrowLeft': previous?.current?.focus(); break
          case 'ArrowRight': case ':': next?.current?.focus(); break
          case 'Enter': e.currentTarget.blur(); break
          default: return
        }
        e.preventDefault(); e.stopPropagation()
      }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return
        drag.current = { id: e.pointerId, x: e.clientX, value }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const origin = drag.current
        if (origin && origin.id === e.pointerId) adjust(origin.value + Math.trunc((e.clientX - origin.x) / 8))
      }}
      onPointerUp={e => {
        if (drag.current?.id !== e.pointerId) return
        drag.current = null; setPrefix(null); e.currentTarget.select()
      }}
      onLostPointerCapture={() => { drag.current = null }} />
    <span className="schedule-clock-digits" aria-hidden="true">{formatted.split('').map((digit, index) =>
      <span className="schedule-clock-digit" key={index}><span className="schedule-clock-reel" style={{ transform: 'translateY(-' + Number(digit) * 10 + '%)' }}>
        {digits.map(n => <span key={n}>{n}</span>)}
      </span></span>
    )}</span>
  </span>
}
