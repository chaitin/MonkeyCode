/**
 * [INPUT]: 读取窗口数字格式、音轨字段值、范围与键盘步长；用 shared/i18n 归一化数字。
 * [OUTPUT]: 展示可用方向键微调的数值输入；向草稿提交数值或无效状态。
 * [POS]: 视频音轨的秒数和音量共用此控件。编辑中保留输入原文，离开时按当前语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { normalizeNumericInput } from '@/shared/i18n/numeric-input'

function readNumber(text: string, decimal: string, previousDecimal?: string): number {
  let digits = normalizeNumericInput(text).trim().replace('−', '-').replace('٫', '.')
  if (decimal === ',' || previousDecimal === ',') digits = digits.replace(',', '.')
  // 秒数最多保留毫秒。不完整或带分组符的输入须由用户修正。
  return /^-?(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(digits) ? Number(digits) : NaN
}

export function VideoAudioField({ label, name, value, min = 0, max, step, format, onChange }: {
  label: string; name: string; value: number; min?: number; max?: number; step: number
  format: Intl.NumberFormat; onChange(value: number): void
}) {
  const [draft, setDraft] = useState<{ text: string; decimal: string }>()
  const decimal = format.formatToParts(1.5).find(part => part.type === 'decimal')?.value ?? '.'
  const finite = Number.isFinite(value)
  const display = draft?.text ?? (finite ? format.format(value) : '')
  return <label>{label}<input type="text" inputMode="decimal" dir="ltr" role="spinbutton" aria-label={name}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={finite ? value : undefined}
    aria-invalid={!finite || value < min || (max !== undefined && value > max)}
    value={display} onChange={event => {
      const text = event.target.value
      const number = readNumber(text, decimal, draft?.decimal)
      setDraft({ text, decimal: text.includes(',') && draft?.decimal === ',' ? ',' : decimal })
      onChange(number)
    }} onBlur={() => { if (finite) setDraft(undefined) }}
    onKeyDown={event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const next = (finite ? value : 0) + (event.key === 'ArrowUp' ? step : -step)
      setDraft(undefined)
      onChange(Math.max(min, Math.min(max ?? Infinity, Math.round(next * 1000) / 1000)))
    }}
  /></label>
}
