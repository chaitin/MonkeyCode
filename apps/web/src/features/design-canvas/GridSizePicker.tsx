/**
 * [INPUT]: 当前切片行列数、桌面语言和应用切片大小的回调。
 * [OUTPUT]: 提供二至四行、二至四列的指针与键盘选择菜单。
 * [POS]: 图片切片工具栏入口；格子沿图片坐标排列，菜单文案随界面语言更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useRef, useState, type PointerEvent } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'

export function GridSizePicker({ columns, rows, disabled, onChange }: {
  columns: number; rows: number; disabled: boolean; onChange(columns: number, rows: number): void
}) {
  const { t, i18n } = useTranslation()
  const digits = new Intl.NumberFormat(i18n.language)
  const size = (width: number, height: number) => digits.format(width) + '×' + digits.format(height)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState({ columns, rows })
  const dragging = useRef<number | null>(null)
  const choose = (columns: number, rows: number) => { onChange(columns, rows); setOpen(false) }
  const position = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const columns = Math.min(4, Math.max(2, Math.ceil((event.clientX - rect.left) / rect.width * 4)))
    const rows = Math.min(4, Math.max(2, Math.ceil((event.clientY - rect.top) / rect.height * 4)))
    setPreview({ columns, rows })
    return { columns, rows }
  }
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setPreview({ columns, rows }) }}>
    <PopoverTrigger render={<button type="button" className="design-grid-picker-trigger" aria-label={t('imageGrid.current', { size: size(columns, rows) })} disabled={disabled} />}>
      <span className="design-grid-picker-icon" aria-hidden="true" /><bdi dir="ltr">{size(columns, rows)}</bdi><HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={8} className="design-grid-picker-popup" onPointerDown={event => event.stopPropagation()}>
      <span className="design-grid-picker-title">{t('imageGrid.choose')}</span>
      <div className="design-grid-picker-cells" role="group" dir="ltr" aria-label={t('imageGrid.drag')} onPointerDown={event => {
        if (event.button !== 0) return
        dragging.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        position(event)
      }} onPointerMove={event => { if (dragging.current === event.pointerId) position(event) }} onPointerUp={event => {
        if (dragging.current !== event.pointerId) return
        dragging.current = null
        const value = position(event)
        choose(value.columns, value.rows)
      }} onPointerCancel={() => { dragging.current = null }}>
        {Array.from({ length: 16 }, (_, index) => {
          const col = index % 4 + 1, row = Math.floor(index / 4) + 1
          return <button key={index} type="button" className={col <= preview.columns && row <= preview.rows ? 'is-highlighted' : ''} aria-label={t('imageGrid.dimensions', { columns: digits.format(Math.max(2, col)), rows: digits.format(Math.max(2, row)) })} onPointerEnter={() => { if (dragging.current === null) setPreview({ columns: Math.max(2, col), rows: Math.max(2, row) }) }} onClick={() => choose(Math.max(2, col), Math.max(2, row))} />
        })}
      </div>
      <span className="design-grid-picker-caption">{t('imageGrid.preview', { size: '\u2066' + size(preview.columns, preview.rows) + '\u2069' })}</span>
    </PopoverContent>
  </Popover>
}
