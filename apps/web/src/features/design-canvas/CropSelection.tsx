/**
 * [INPUT]: 读取图片的旋转、翻转、裁剪草稿、显示比例和窗口语言。
 * [OUTPUT]: 按原图坐标回传拖动后的选区，为八个控制点提供本地化名称。
 * [POS]: 画布裁剪覆盖层，取消拖动时恢复起始选区，保存交给画布。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useRef, type PointerEvent } from 'react'
import type { CanvasCrop, ImageCanvasNode } from '@monkeyai/protocol'
import { dragCrop } from './crop-geometry'

export function CropSelection({ node, crop, ratio, scale, disabled, onChange }: { node: ImageCanvasNode; crop: CanvasCrop; ratio: number; scale: number; disabled: boolean; onChange(value: CanvasCrop): void }) {
  const { t } = useTranslation()
  const drag = useRef<{ id: number; x: number; y: number; crop: CanvasCrop; handle: string } | null>(null)
  const start = (event: PointerEvent, handle: string) => {
    event.stopPropagation(); event.preventDefault()
    if (disabled || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, crop, handle }
  }
  return <div className="design-crop-overlay" onPointerDown={event => event.stopPropagation()} onPointerMove={event => {
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    event.stopPropagation()
    const dx = (event.clientX - current.x) / scale, dy = (event.clientY - current.y) / scale
    const angle = -(node.rotation ?? 0) * Math.PI / 180
    onChange(dragCrop(current.crop, current.handle,
      (dx * Math.cos(angle) - dy * Math.sin(angle)) * (node.flipX ? -1 : 1) / node.width,
      (dx * Math.sin(angle) + dy * Math.cos(angle)) * (node.flipY ? -1 : 1) / node.height, ratio))
  }} onPointerUp={event => { event.stopPropagation(); drag.current = null }} onPointerCancel={event => { event.stopPropagation(); if (drag.current) onChange(drag.current.crop); drag.current = null }}>
    <div className="design-crop-selection" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }} onPointerDown={event => start(event, 'move')}>
      <div className="design-crop-thirds" />
      {['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(handle => <button key={handle} type="button" tabIndex={-1} aria-label={t(`mediaInspector.cropEditor.${handle}`)} className={`design-crop-handle handle-${handle}`} onPointerDown={event => start(event, handle)} />)}
    </div>
  </div>
}
