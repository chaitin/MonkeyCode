/**
 * [INPUT]: 图片的旋转和翻转、归一化分割线、视图缩放与桌面语言。
 * [OUTPUT]: 提供可拖动的行列分割线及每个切片的图像尺寸。
 * [POS]: 叠在原图上的编辑控件，沿物理图像坐标回报变更；取消拖动时恢复原分割线。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useRef, type PointerEvent } from 'react'
import type { ImageCanvasNode } from '@monkeyai/protocol'

type Axis = 'columns' | 'rows'

export function GridSliceSelection({ node, columns, rows, scale, disabled, onChange }: {
  node: ImageCanvasNode; columns: number[]; rows: number[]; scale: number; disabled: boolean
  onChange(axis: Axis, lines: number[]): void
}) {
  const { t, i18n } = useTranslation()
  const digits = new Intl.NumberFormat(i18n.language, { useGrouping: false, maximumFractionDigits: 0 })
  const drag = useRef<{ id: number; axis: Axis; index: number; clientX: number; clientY: number; lines: number[] } | null>(null)
  const start = (event: PointerEvent<HTMLButtonElement>, axis: Axis, index: number) => {
    event.preventDefault(); event.stopPropagation()
    if (disabled || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, axis, index, clientX: event.clientX, clientY: event.clientY, lines: [...(axis === 'columns' ? columns : rows)] }
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    const angle = -(node.rotation ?? 0) * Math.PI / 180
    const dx = (event.clientX - current.clientX) / scale, dy = (event.clientY - current.clientY) / scale
    const delta = current.axis === 'columns'
      ? (dx * Math.cos(angle) - dy * Math.sin(angle)) * (node.flipX ? -1 : 1) / node.width
      : (dx * Math.sin(angle) + dy * Math.cos(angle)) * (node.flipY ? -1 : 1) / node.height
    const lines = [...current.lines]
    lines[current.index] = Math.max((lines[current.index - 1] ?? 0) + 0.02, Math.min((lines[current.index + 1] ?? 1) - 0.02, lines[current.index]! + delta))
    onChange(current.axis, lines)
  }
  const stop = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (!drag.current || drag.current.id !== event.pointerId) return
    event.stopPropagation()
    if (cancel) onChange(drag.current.axis, drag.current.lines)
    drag.current = null
  }
  return <div className="design-grid-overlay" onPointerDown={event => event.stopPropagation()}>
    {columns.map((value, index) => <button key={`column-${index}`} type="button" className="design-grid-line is-column" style={{ left: `${value * 100}%` }} aria-label={t('imageGrid.column', { index: digits.format(index + 1) })} disabled={disabled} onPointerDown={event => start(event, 'columns', index)} onPointerMove={move} onPointerUp={stop} onPointerCancel={event => stop(event, true)} />)}
    {rows.map((value, index) => <button key={`row-${index}`} type="button" className="design-grid-line is-row" style={{ top: `${value * 100}%` }} aria-label={t('imageGrid.row', { index: digits.format(index + 1) })} disabled={disabled} onPointerDown={event => start(event, 'rows', index)} onPointerMove={move} onPointerUp={stop} onPointerCancel={event => stop(event, true)} />)}
    {[0, ...rows].map((top, row) => [0, ...columns].map((left, col) => <span key={`${row}-${col}`} dir="ltr" className="design-grid-cell-label" style={{ left: `${(left + (columns[col] ?? 1)) * 50}%`, top: `${(top + (rows[row] ?? 1)) * 50}%` }}>{digits.format(row + 1)}-{digits.format(col + 1)} · {digits.format(node.width * ((columns[col] ?? 1) - left))}×{digits.format(node.height * ((rows[row] ?? 1) - top))}</span>))}
  </div>
}
