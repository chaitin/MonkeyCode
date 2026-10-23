import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { WorkspaceChatSide } from '@/shared/prefs/store'

interface DragSession {
  pointerId: number
  offsetX: number
  offsetY: number
  width: number
  height: number
}

// 六个点固定在普通任务对话卡片左上角。按住后整块跟着指针走，松手停到工作区左侧或右侧。
export function WorkspaceChatDock({ side, onSideChange }: {
  side: WorkspaceChatSide
  onSideChange(side: WorkspaceChatSide): void
}) {
  const [dragging, setDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragSession | null>(null)
  const previewRef = useRef<WorkspaceChatSide>(side)
  const sideRef = useRef(side)
  const onSideChangeRef = useRef(onSideChange)
  const stopDragRef = useRef<(() => void) | null>(null)
  sideRef.current = side
  onSideChangeRef.current = onSideChange

  useEffect(() => () => { stopDragRef.current?.() }, [])

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    stopDragRef.current?.()
    const panel = panelOf(event.currentTarget)
    const stage = stageOf(event.currentTarget)
    if (!panel || !stage) return
    event.preventDefault()
    event.stopPropagation()
    const rect = panel.getBoundingClientRect()
    const drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    }
    const shield = document.createElement('div')
    shield.className = 'design-chat-drag-shield'
    document.body.append(shield)
    document.body.classList.add('is-chat-dragging')
    dragRef.current = drag
    previewRef.current = movePanel(panel, stage, event.clientX, event.clientY, drag, side)
    setDragging(true)
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* synthetic test events have no capture */ }

    let settled = false
    const finish = (commit: boolean) => {
      if (settled) return
      settled = true
      dragRef.current = null
      stopDragRef.current = null
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      window.removeEventListener('mouseup', endMouse, true)
      window.removeEventListener('blur', endBlur)
      shield.remove()
      document.body.classList.remove('is-chat-dragging')
      const nextSide = previewRef.current
      clearDockPreview(stageOf(rootRef.current) ?? stage)
      clearPanelPlacement(panelOf(rootRef.current) ?? panel)
      setDragging(false)
      if (commit && nextSide !== sideRef.current) onSideChangeRef.current(nextSide)
    }
    const samePointer = (next: PointerEvent) => dragRef.current?.pointerId === next.pointerId
    const move = (next: PointerEvent) => {
      const current = dragRef.current
      const activePanel = panelOf(rootRef.current)
      const activeStage = stageOf(rootRef.current)
      if (!current || !samePointer(next) || !activePanel || !activeStage) return
      next.preventDefault()
      previewRef.current = movePanel(activePanel, activeStage, next.clientX, next.clientY, current, sideRef.current)
    }
    const end = (next: PointerEvent) => {
      if (!samePointer(next)) return
      finish(true)
    }
    const endMouse = (next: MouseEvent) => {
      if (next.buttons !== 0) return
      finish(true)
    }
    const endBlur = () => finish(true)
    stopDragRef.current = () => finish(false)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    window.addEventListener('mouseup', endMouse, true)
    window.addEventListener('blur', endBlur)
  }

  return (
    <div ref={rootRef} className="workspace-chat-dock">
      <button
        type="button"
        className={'workspace-chat-dock-handle' + (dragging ? ' is-dragging' : '')}
        aria-label="拖动对话栏到左侧或右侧"
        title="拖到左侧或右侧"
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          onSideChange(event.key === 'ArrowLeft' ? 'left' : 'right')
        }}
        onPointerDown={startDrag}
      >
        <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
          {[2, 5, 8].flatMap(y => [2.5, 7.5].map(x => <circle key={`${x}-${y}`} cx={x} cy={y + 2} r="1.15" fill="currentColor" />))}
        </svg>
      </button>
    </div>
  )
}

function panelOf(node: Element | null) {
  const panel = node?.closest('#conversation')
  return panel instanceof HTMLElement ? panel : null
}

function stageOf(node: Element | null) {
  const stage = node?.closest('.workspace-stage')
  return stage instanceof HTMLElement ? stage : null
}

function movePanel(panel: HTMLElement, stage: HTMLElement, x: number, y: number, drag: DragSession, fallback: WorkspaceChatSide) {
  const preview = sideFromPointer(stage, x, fallback)
  panel.style.position = 'fixed'
  panel.style.zIndex = '2147483645'
  panel.style.left = `${x - drag.offsetX}px`
  panel.style.top = `${y - drag.offsetY}px`
  panel.style.width = `${drag.width}px`
  panel.style.height = `${drag.height}px`
  panel.style.maxHeight = `${drag.height}px`
  paintDockPreview(stage, preview, panel.offsetWidth)
  return preview
}

function clearPanelPlacement(panel: HTMLElement | null) {
  if (!panel) return
  for (const property of ['position', 'z-index', 'left', 'top', 'width', 'height', 'max-height']) panel.style.removeProperty(property)
}

function sideFromPointer(stage: HTMLElement, x: number, fallback: WorkspaceChatSide): WorkspaceChatSide {
  const rect = stage.getBoundingClientRect()
  if (rect.width <= 0) return fallback
  return x < rect.left + rect.width / 2 ? 'left' : 'right'
}

function paintDockPreview(stage: HTMLElement, preview: WorkspaceChatSide, width: number) {
  stage.style.setProperty('--workspace-chat-dock-preview-width', `${width}px`)
  stage.classList.add('is-docking')
  stage.setAttribute('data-dock-preview', preview)
}

function clearDockPreview(stage: HTMLElement | null) {
  stage?.classList.remove('is-docking')
  stage?.removeAttribute('data-dock-preview')
  stage?.style.removeProperty('--workspace-chat-dock-preview-width')
}
