/**
 * [INPUT]: 依赖文件树 DOM、会话宽度约束及尺寸提交回调。
 * [OUTPUT]: 目录树分隔线支持指针、方向键和双击复位；按界面方向计算宽度，拖动结束提交，取消还原。
 * [POS]: FilesWorkspace 的缩放交互；沿用工作区拖动遮罩，避免预览吞掉指针，正文保留最小宽度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FILE_TREE_WIDTH } from '@/shared/session-ui-state'

const MIN_READER_WIDTH = 320
const KEYBOARD_STEP = 24
export const fileTreeSizing = {
  '--files-tree-width': `${FILE_TREE_WIDTH.default}px`,
  '--files-tree-min-width': `${FILE_TREE_WIDTH.min}px`,
  '--files-tree-max-width': `${FILE_TREE_WIDTH.max}px`,
  '--files-reader-min-width': `${MIN_READER_WIDTH}px`,
} as CSSProperties
const limitFor = (container: HTMLElement) => Math.max(FILE_TREE_WIDTH.min, Math.min(FILE_TREE_WIDTH.max, Math.floor(container.getBoundingClientRect().width - MIN_READER_WIDTH)))

export function FileTreeResize({ treeId, width, onResize }: { treeId: string; width?: number; onResize(width: number): void }) {
  const { t } = useTranslation()
  const handle = useRef<HTMLDivElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const [measured, setMeasured] = useState<{ width: number; max: number } | null>(null)
  useLayoutEffect(() => {
    const tree = handle.current!.parentElement!, container = tree.parentElement!
    const measure = () => {
      const size = Math.round(tree.getBoundingClientRect().width), max = limitFor(container)
      if (size > 0) setMeasured(previous => previous?.width === size && previous.max === max ? previous : { width: size, max })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(tree)
    observer?.observe(container)
    return () => observer?.disconnect()
  }, [width])
  useEffect(() => () => stop.current?.(), [])
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    stop.current?.()
    event.preventDefault()
    event.stopPropagation()
    const rail = event.currentTarget, tree = rail.parentElement!, container = tree.parentElement!
    const rtl = document.documentElement.dir === 'rtl'
    const previous = container.style.getPropertyValue('--files-tree-width')
    const startWidth = tree.getBoundingClientRect().width, startX = event.clientX, pointerId = event.pointerId
    let nextWidth = startWidth, moved = false
    let shield: HTMLDivElement | undefined
    try { rail.setPointerCapture(pointerId) } catch { /* 合成事件没有指针捕获。 */ }
    const finish = (commit: boolean) => {
      stop.current = null
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cancel)
      shield?.remove()
      if (rail.hasPointerCapture?.(pointerId)) rail.releasePointerCapture(pointerId)
      container.removeAttribute('data-tree-resizing')
      if (commit && moved && rtl === (document.documentElement.dir === 'rtl')) onResize(nextWidth)
      else container.style.setProperty('--files-tree-width', previous)
    }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      next.preventDefault()
      if (!moved && Math.abs(next.clientX - startX) < 3) return
      if (!moved) {
        shield = document.createElement('div')
        shield.className = 'files-tree-resize-shield'
        document.body.append(shield)
        container.setAttribute('data-tree-resizing', '')
      }
      moved = true
      nextWidth = Math.round(Math.max(FILE_TREE_WIDTH.min, Math.min(limitFor(container), startWidth + (rtl ? startX - next.clientX : next.clientX - startX))))
      container.style.setProperty('--files-tree-width', `${nextWidth}px`)
    }
    const end = (next: PointerEvent) => { if (next.pointerId === pointerId) finish(true) }
    const cancel = () => finish(false)
    stop.current = cancel
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', cancel)
  }
  return <div ref={handle} className="files-tree-resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-controls={treeId}
    aria-label={t('workspace.fileTree.resize')} title={t('workspace.fileTree.resizeHint')}
    aria-valuemin={FILE_TREE_WIDTH.min} aria-valuemax={measured?.max ?? FILE_TREE_WIDTH.max} aria-valuenow={measured?.width ?? width ?? FILE_TREE_WIDTH.default}
    onPointerDown={start} onLostPointerCapture={() => stop.current?.()} onDoubleClick={() => onResize(FILE_TREE_WIDTH.default)} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      const tree = event.currentTarget.parentElement!, max = limitFor(tree.parentElement!)
      const growKey = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
      const next = event.key === 'Home' ? FILE_TREE_WIDTH.min : event.key === 'End' ? max : tree.getBoundingClientRect().width + (event.key === growKey ? KEYBOARD_STEP : -KEYBOARD_STEP)
      onResize(Math.max(FILE_TREE_WIDTH.min, Math.min(max, next)))
    }} />
}
