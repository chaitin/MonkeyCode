/**
 * [INPUT]: 依赖受控配对码、React 键盘和剪贴板事件，以及桌面统一的全角与阿拉伯数字归一。
 * [OUTPUT]: 提供居中紧凑的四格-四格输入、逐格覆盖、键盘移动、删除、全选和粘贴；输出仍为 XXXX-XXXX。
 * [POS]: 手机配对码专用输入；焦点落在非编辑节点，避免激活 IME，不使用密码字段或全局输入法设置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { normalizeDecimalDigits } from '@/shared/i18n/numeric-input'
import { cn } from '@monkeyai/ui/lib/utils'

interface Props {
  id: string
  labelledBy: string
  describedBy?: string
  value: string
  onChange(value: string): void
  disabled?: boolean
  invalid?: boolean
}

function normalize(value: string): string {
  const code = normalizeDecimalDigits(value)
    .replace(/[Ａ-Ｚａ-ｚ]/g, letter => letter.normalize('NFKC'))
    .replace(/[\s‐‑－-]/g, '')
  return /^[A-Za-z2-9]{1,8}$/.test(code) ? code.toUpperCase() : ''
}

const format = (value: string) => value.length > 4 ? `${value.slice(0, 4)}-${value.slice(4)}` : value

export function PairingCodeInput({ id, labelledBy, describedBy, value, onChange, disabled = false, invalid = false }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  const [focused, setFocused] = useState(false)
  const [selected, setSelected] = useState(false)
  const digits = normalize(value)

  useEffect(() => { root.current?.focus() }, [])
  useEffect(() => { if (!value) { setActive(0); setSelected(false) } }, [value])

  const insert = (text: string) => {
    const next = normalize(text)
    if (!next) return
    const start = selected || next.length === 8 ? 0 : active
    if (start + next.length > 8) return
    const updated = selected ? next : digits.slice(0, start) + next + digits.slice(start + next.length)
    onChange(format(updated))
    setActive(Math.min(start + next.length, 7))
    setSelected(false)
  }
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'a') { event.preventDefault(); setSelected(true) }
      return
    }
    if (event.altKey) return
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      const index = event.key === 'Backspace' && active >= digits.length ? Math.max(0, active - 1) : active
      onChange(selected ? '' : format(digits.slice(0, index) + digits.slice(index + 1)))
      setActive(selected ? 0 : index)
      setSelected(false)
      return
    }
    const positions: Record<string, number> = { ArrowLeft: Math.max(0, active - 1), ArrowRight: Math.min(active + 1, digits.length, 7), Home: 0, End: Math.min(digits.length, 7) }
    if (event.key in positions) {
      event.preventDefault()
      setActive(positions[event.key]!)
      setSelected(false)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.closest('form')?.requestSubmit()
      return
    }
    // 非编辑节点不会开启 IME；物理键兜底兼容当前键盘仍处于中文布局的情况。
    const typed = event.key.length === 1 ? normalize(event.key) : ''
    const character = typed || (
      /^Key[A-Z]$/.test(event.code) ? event.code.slice(3)
        : /^(?:Digit|Numpad)[2-9]$/.test(event.code) ? event.code.at(-1)! : '')
    if (character) { event.preventDefault(); insert(character) }
  }

  return <div
    ref={root}
    id={id}
    role="textbox"
    dir="ltr"
    tabIndex={disabled ? -1 : 0}
    aria-labelledby={labelledBy}
    aria-describedby={describedBy}
    aria-invalid={invalid}
    aria-disabled={disabled}
    aria-multiline={false}
    contentEditable={false}
    className={cn('mx-auto grid w-[224px] max-w-full select-none grid-cols-[repeat(4,minmax(0,1fr))_8px_repeat(4,minmax(0,1fr))] gap-1 rounded-md outline-none', disabled && 'opacity-50')}
    onFocus={() => setFocused(true)}
    onBlur={() => { setFocused(false); setSelected(false) }}
    onKeyDown={keyDown}
    onPaste={event => {
      event.preventDefault()
      if (!disabled) insert(event.clipboardData.getData('text'))
    }}
  >
    <span className="sr-only" aria-live="polite">{digits}</span>
    {Array.from({ length: 8 }, (_, index) => <Fragment key={index}>
      {index === 4 && <span aria-hidden="true" data-pairing-code-separator className="flex items-center justify-center text-muted-foreground">-</span>}
      <span
      aria-hidden="true"
      data-pairing-code-slot
      className={cn('relative flex h-8 min-w-0 cursor-text items-center justify-center rounded-md border border-input bg-transparent font-mono text-base dark:bg-input/30', invalid && 'border-destructive', focused && (selected || active === index) && 'border-ring ring-2 ring-ring/50')}
      onClick={() => {
        if (disabled) return
        setActive(Math.min(index, digits.length))
        setSelected(false)
        root.current?.focus()
      }}
    >
      {digits[index]}
      {focused && !disabled && !selected && active === index && !digits[index] && <span className="h-4 w-px animate-pulse bg-foreground motion-reduce:animate-none" />}
    </span></Fragment>)}
  </div>
}
