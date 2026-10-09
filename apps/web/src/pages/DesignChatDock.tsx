import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { DesignChatSide } from '@/shared/prefs/store'

interface DragSession {
  pointerId: number
  offsetX: number
  offsetY: number
  width: number
  height: number
}

interface ResizeSession {
  pointerId: number
  startX: number
  startWidth: number
  width: number
}

const MIN_CHAT_WIDTH = 320
const MAX_CHAT_WIDTH = 960
const MIN_CANVAS_WIDTH = 320

// 六个点固定在对话栏左上角。按住后整块对话栏跟着指针走，松手停到对应一侧。
export function DesignChatDock({ side, width, onSideChange, onWidthChange }: {
  side: DesignChatSide
  width?: number
  onSideChange(side: DesignChatSide): void
  onWidthChange(width: number): void
}) {
  const [dragging, setDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragSession | null>(null)
  const resizeRef = useRef<ResizeSession | null>(null)
  const previewRef = useRef<DesignChatSide>(side)
  const sideRef = useRef(side)
  const widthRef = useRef(width)
  const onSideChangeRef = useRef(onSideChange)
  const onWidthChangeRef = useRef(onWidthChange)
  const stopDragRef = useRef<(() => void) | null>(null)
  const stopResizeRef = useRef<(() => void) | null>(null)
  sideRef.current = side
  widthRef.current = width
  onSideChangeRef.current = onSideChange
  onWidthChangeRef.current = onWidthChange

  useEffect(() => () => {
    stopDragRef.current?.()
    stopResizeRef.current?.()
  }, [])

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    // A missed pointerup used to leave the previous drag permanently active until refresh.
    stopDragRef.current?.()
    const chat = chatOf(event.currentTarget)
    const body = event.currentTarget.closest('.design-session-body')
    if (!chat || !(body instanceof HTMLElement)) return
    event.preventDefault()
    event.stopPropagation()
    const rect = chat.getBoundingClientRect()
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
    previewRef.current = moveChat(chat, body, event.clientX, event.clientY, drag, side)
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
      clearDockPreview(rootRef.current)
      clearChatPlacement(chatOf(rootRef.current))
      if (widthRef.current !== undefined) setChatWidth(widthRef.current)
      setDragging(false)
      if (commit && nextSide !== sideRef.current) onSideChangeRef.current(nextSide)
    }
    const samePointer = (next: PointerEvent) => dragRef.current?.pointerId === next.pointerId
    const move = (next: PointerEvent) => {
      const current = dragRef.current
      const activeChat = chatOf(rootRef.current)
      const activeBody = rootRef.current?.closest('.design-session-body')
      if (!current || !samePointer(next) || !activeChat || !(activeBody instanceof HTMLElement)) return
      next.preventDefault()
      previewRef.current = moveChat(activeChat, activeBody, next.clientX, next.clientY, current, sideRef.current)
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

  const resizeLimit = (body: HTMLElement) => Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, body.getBoundingClientRect().width - MIN_CANVAS_WIDTH - 8))
  const clampWidth = (next: number, body: HTMLElement) => Math.round(Math.min(resizeLimit(body), Math.max(MIN_CHAT_WIDTH, next)))
  const setChatWidth = (next: number) => {
    const chat = chatOf(rootRef.current)
    const body = rootRef.current?.closest('.design-session-body')
    if (!chat || !(body instanceof HTMLElement)) return widthRef.current ?? MIN_CHAT_WIDTH
    const value = clampWidth(next, body)
    chat.style.width = `${value}px`
    return value
  }
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    stopResizeRef.current?.()
    const chat = chatOf(event.currentTarget)
    if (!chat) return
    event.preventDefault()
    event.stopPropagation()
    const startWidth = chat.getBoundingClientRect().width
    resizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth }
    document.body.classList.add('is-chat-resizing')
    const shield = document.createElement('div')
    shield.className = 'design-chat-resize-shield'
    document.body.append(shield)

    let settled = false
    const finish = (commit: boolean) => {
      if (settled) return
      settled = true
      const value = resizeRef.current?.width
      resizeRef.current = null
      stopResizeRef.current = null
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cancel)
      shield.remove()
      document.body.classList.remove('is-chat-resizing')
      if (commit && value !== undefined) onWidthChangeRef.current(value)
      else if (widthRef.current !== undefined) setChatWidth(widthRef.current)
      else chat.style.removeProperty('width')
    }
    const move = (next: PointerEvent) => {
      const current = resizeRef.current
      if (!current || next.pointerId !== current.pointerId) return
      next.preventDefault()
      const direction = sideRef.current === 'left' ? 1 : -1
      current.width = setChatWidth(current.startWidth + (next.clientX - current.startX) * direction)
    }
    const end = (next: PointerEvent) => {
      if (next.pointerId === resizeRef.current?.pointerId) finish(true)
    }
    const cancel = () => finish(false)
    stopResizeRef.current = cancel
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', cancel)
  }
  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const direction = event.key === 'ArrowRight' ? 1 : -1
    const panelDirection = side === 'left' ? direction : -direction
    event.preventDefault()
    onWidthChangeRef.current(setChatWidth((widthRef.current ?? chatOf(event.currentTarget)?.getBoundingClientRect().width ?? MIN_CHAT_WIDTH) + panelDirection * 24))
  }

  return (
    <>
      <div
        className="design-chat-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label="调整对话栏宽度"
        aria-orientation="vertical"
        aria-valuemin={MIN_CHAT_WIDTH}
        aria-valuemax={MAX_CHAT_WIDTH}
        aria-valuenow={width ? Math.round(width) : undefined}
        title="拖动调整对话栏宽度"
        onKeyDown={resizeWithKeyboard}
        onPointerDown={startResize}
      />
      <div ref={rootRef} className="design-chat-dock">
        <button
        id="design-chat-dock-handle"
        type="button"
        className={'design-chat-dock-handle' + (dragging ? ' is-dragging' : '')}
        aria-label="拖动对话栏到左侧或右侧"
        title="拖到左侧或右侧"
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          onSideChange(event.key === 'ArrowLeft' ? 'left' : 'right')
        }}
        onPointerDown={startDrag}
      >
        <GripIcon />
        </button>
      </div>
    </>
  )
}

function chatOf(node: Element | null) {
  const chat = node?.closest('.design-session-chat')
  return chat instanceof HTMLElement ? chat : null
}

function moveChat(chat: HTMLElement, body: HTMLElement, x: number, y: number, drag: DragSession, fallback: DesignChatSide) {
  const preview = sideFromPointer(body, x, fallback)
  chat.style.position = 'fixed'
  chat.style.zIndex = '2147483645'
  chat.style.left = `${x - drag.offsetX}px`
  chat.style.top = `${y - drag.offsetY}px`
  chat.style.width = `${drag.width}px`
  chat.style.height = `${drag.height}px`
  chat.style.maxHeight = `${drag.height}px`
  paintDockPreview(body, preview, x)
  return preview
}

function clearChatPlacement(chat: HTMLElement | null) {
  if (!chat) return
  for (const property of ['position', 'z-index', 'left', 'top', 'width', 'height', 'max-height']) chat.style.removeProperty(property)
}

function sideFromPointer(body: Element | null, x: number, fallback: DesignChatSide): DesignChatSide {
  if (!body) return fallback
  const rect = body.getBoundingClientRect()
  if (rect.width <= 0) return fallback
  return x < rect.left + rect.width / 2 ? 'left' : 'right'
}

function paintDockPreview(body: Element | null, preview: DesignChatSide, x?: number) {
  if (!body) return
  const chat = body.querySelector('.design-session-chat')
  const bodyRect = body.getBoundingClientRect()
  if (chat instanceof HTMLElement && body instanceof HTMLElement) {
    body.style.setProperty('--design-chat-dock-preview-width', `${chat.offsetWidth}px`)
    body.style.setProperty('--design-chat-dock-preview-x', `${x ?? bodyRect.left + (preview === 'left' ? chat.offsetWidth / 2 : bodyRect.width - chat.offsetWidth / 2)}px`)
    body.style.setProperty('--design-chat-dock-preview-top', `${bodyRect.top + 8}px`)
    body.style.setProperty('--design-chat-dock-preview-height', `${Math.max(0, bodyRect.height - 16)}px`)
  }
  body.classList.add('is-docking')
  body.setAttribute('data-dock-preview', preview)
}

function clearDockPreview(node: Element | null) {
  const body = node?.closest('.design-session-body') ?? node
  body?.classList.remove('is-docking')
  body?.removeAttribute('data-dock-preview')
  if (body instanceof HTMLElement) {
    body.style.removeProperty('--design-chat-dock-preview-width')
    body.style.removeProperty('--design-chat-dock-preview-x')
    body.style.removeProperty('--design-chat-dock-preview-top')
    body.style.removeProperty('--design-chat-dock-preview-height')
  }
}

function GripIcon() {
  return (
    <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
      {[2, 5, 8].flatMap(y => [2.5, 7.5].map(x => <circle key={`${x}-${y}`} cx={x} cy={y + 2} r="1.15" fill="currentColor" />))}
    </svg>
  )
}
