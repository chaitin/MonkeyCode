/**
 * [INPUT]: 对话栏当前停靠边、保存的宽高与布局提交回调。
 * [OUTPUT]: 提供 WorkspaceChatDock 与统一尺寸约束，CSS 布局和停靠预览共用响应式默认宽高；支持四边停靠、缩放和键盘调节；移动达到 5px 才进入拖动，单击不改变布局，Esc、取消或失焦恢复原位；按实际尺寸报告无障碍值。
 * [POS]: SessionWorkspace 的统一对话布局交互；拖动期间直接更新栏尺寸，结束时交回容器保存，预览与缩放都扣除内边距和面板间隙。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { SessionChatSide } from '@/shared/session-ui-state'

interface DragSession {
  pointerId: number
  offsetX: number
  offsetY: number
  width: number
  height: number
}

interface ResizeSession {
  pointerId: number
  axis: 'x' | 'y'
  start: number
  startSize: number
  size: number
}

const MIN_CHAT_WIDTH = 320
const MAX_CHAT_WIDTH = 960
const MIN_CANVAS_WIDTH = 320
const MIN_CHAT_HEIGHT = 220
const MAX_CHAT_HEIGHT = 720
const MIN_CANVAS_HEIGHT = 240
const DEFAULT_CHAT_WIDTH = { min: 360, viewport: 34, max: 520 }
const DEFAULT_CHAT_HEIGHT = { min: 280, viewport: 36, max: 420 }
const PANEL_GAP = 8
const DRAG_THRESHOLD = 5

// -- CSS 与指针、键盘共用尺寸约束，预留另一侧工具的最小空间。 --
export const workspaceChatConstraints = {
  '--workspace-chat-default-width': `clamp(${DEFAULT_CHAT_WIDTH.min}px, ${DEFAULT_CHAT_WIDTH.viewport}vw, ${DEFAULT_CHAT_WIDTH.max}px)`,
  '--workspace-chat-default-height': `clamp(${DEFAULT_CHAT_HEIGHT.min}px, ${DEFAULT_CHAT_HEIGHT.viewport}vh, ${DEFAULT_CHAT_HEIGHT.max}px)`,
  '--workspace-chat-min-width': `${MIN_CHAT_WIDTH}px`,
  '--workspace-chat-max-width': `${MAX_CHAT_WIDTH}px`,
  '--workspace-tools-min-width': `${MIN_CANVAS_WIDTH}px`,
  '--workspace-chat-min-height': `${MIN_CHAT_HEIGHT}px`,
  '--workspace-chat-max-height': `${MAX_CHAT_HEIGHT}px`,
  '--workspace-tools-min-height': `${MIN_CANVAS_HEIGHT}px`,
  '--workspace-panel-gap': `${PANEL_GAP}px`,
} as CSSProperties

function contentSize(body: HTMLElement) {
  const rect = body.getBoundingClientRect()
  const style = window.getComputedStyle(body)
  const px = (value: string) => Number.parseFloat(value) || 0
  return {
    width: rect.width - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderLeftWidth) - px(style.borderRightWidth),
    height: rect.height - px(style.paddingTop) - px(style.paddingBottom) - px(style.borderTopWidth) - px(style.borderBottomWidth),
  }
}

function limitFor(body: HTMLElement, axis: 'x' | 'y') {
  const rect = contentSize(body)
  return axis === 'y'
    ? Math.max(MIN_CHAT_HEIGHT, Math.min(MAX_CHAT_HEIGHT, Math.floor(rect.height - MIN_CANVAS_HEIGHT - PANEL_GAP)))
    : Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, Math.floor(rect.width - MIN_CANVAS_WIDTH - PANEL_GAP)))
}

// 六个点固定在对话栏左上角。按住后整块对话栏跟着指针走，松手停到离对话栏中心最近的一边。
export function WorkspaceChatDock({ side, width, height, onSideChange, onWidthChange, onHeightChange }: {
  side: SessionChatSide
  width?: number
  height?: number
  onSideChange(side: SessionChatSide): void
  onWidthChange(width: number): void
  onHeightChange?(height: number): void
}) {
  const { t } = useTranslation()
  const [dragging, setDragging] = useState(false)
  const [measured, setMeasured] = useState<{ size: number; max: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragSession | null>(null)
  const resizeRef = useRef<ResizeSession | null>(null)
  const previewRef = useRef<SessionChatSide>(side)
  const sideRef = useRef(side)
  const widthRef = useRef(width)
  const heightRef = useRef(height)
  const onSideChangeRef = useRef(onSideChange)
  const onWidthChangeRef = useRef(onWidthChange)
  const onHeightChangeRef = useRef(onHeightChange)
  const stopDragRef = useRef<(() => void) | null>(null)
  const stopResizeRef = useRef<(() => void) | null>(null)
  sideRef.current = side
  widthRef.current = width
  heightRef.current = height
  onSideChangeRef.current = onSideChange
  onWidthChangeRef.current = onWidthChange
  onHeightChangeRef.current = onHeightChange
  const band = side === 'top' || side === 'bottom'

  useLayoutEffect(() => {
    const chat = chatOf(rootRef.current)
    const body = chat?.closest<HTMLElement>('.session-workspace')
    if (!chat || !body) return
    const measure = () => {
      const rect = chat.getBoundingClientRect()
      const size = Math.round(band ? rect.height : rect.width)
      const max = limitFor(body, band ? 'y' : 'x')
      if (size > 0) setMeasured(previous => previous?.size === size && previous.max === max ? previous : { size, max })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(chat)
    observer?.observe(body)
    return () => observer?.disconnect()
  }, [band, width, height])

  useEffect(() => () => {
    stopDragRef.current?.()
    stopResizeRef.current?.()
  }, [])

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    // 开始下一次拖动前清理旧监听，避免丢失 pointerup 后抓手卡住。
    stopDragRef.current?.()
    const chat = chatOf(event.currentTarget)
    const body = event.currentTarget.closest('.session-workspace')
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
    shield.className = 'workspace-chat-drag-shield'
    dragRef.current = drag
    previewRef.current = side
    const startX = event.clientX, startY = event.clientY
    let active = false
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
      window.removeEventListener('keydown', cancelWithEscape, true)
      shield.remove()
      if (!active) return
      document.body.classList.remove('is-chat-dragging')
      const nextSide = commit ? previewRef.current : sideRef.current
      clearDockPreview(rootRef.current)
      clearChatPlacement(chatOf(rootRef.current))
      if (nextSide === 'top' || nextSide === 'bottom') {
        if (heightRef.current !== undefined) setChatHeight(heightRef.current)
      } else if (widthRef.current !== undefined) setChatWidth(widthRef.current)
      setDragging(false)
      if (commit && nextSide !== sideRef.current) onSideChangeRef.current(nextSide)
    }
    const samePointer = (next: PointerEvent) => dragRef.current?.pointerId === next.pointerId
    const move = (next: PointerEvent) => {
      const current = dragRef.current
      const activeChat = chatOf(rootRef.current)
      const activeBody = rootRef.current?.closest('.session-workspace')
      if (!current || !samePointer(next) || !activeChat || !(activeBody instanceof HTMLElement)) return
      if (!active) {
        if (Math.hypot(next.clientX - startX, next.clientY - startY) < DRAG_THRESHOLD) return
        active = true
        document.body.append(shield)
        document.body.classList.add('is-chat-dragging')
        setDragging(true)
      }
      next.preventDefault()
      previewRef.current = moveChat(activeChat, activeBody, next.clientX, next.clientY, current, sideRef.current, widthRef.current, heightRef.current)
    }
    const end = (next: PointerEvent) => {
      if (!samePointer(next)) return
      finish(next.type !== 'pointercancel')
    }
    const endMouse = (next: MouseEvent) => {
      if (next.buttons !== 0) return
      finish(true)
    }
    const endBlur = () => finish(false)
    const cancelWithEscape = (next: KeyboardEvent) => {
      if (next.key === 'Escape') { next.preventDefault(); finish(false) }
    }
    stopDragRef.current = () => finish(false)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    window.addEventListener('mouseup', endMouse, true)
    window.addEventListener('blur', endBlur)
    window.addEventListener('keydown', cancelWithEscape, true)
  }

  const clampSize = (next: number, body: HTMLElement, axis: 'x' | 'y') => Math.round(Math.min(limitFor(body, axis), Math.max(axis === 'y' ? MIN_CHAT_HEIGHT : MIN_CHAT_WIDTH, next)))
  const setChatWidth = (next: number) => {
    const chat = chatOf(rootRef.current)
    const body = rootRef.current?.closest('.session-workspace')
    if (!chat || !(body instanceof HTMLElement)) return widthRef.current ?? MIN_CHAT_WIDTH
    const value = clampSize(next, body, 'x')
    chat.style.width = `${value}px`
    return value
  }
  const setChatHeight = (next: number) => {
    const chat = chatOf(rootRef.current)
    const body = rootRef.current?.closest('.session-workspace')
    if (!chat || !(body instanceof HTMLElement)) return heightRef.current ?? MIN_CHAT_HEIGHT
    const value = clampSize(next, body, 'y')
    chat.style.height = `${value}px`
    return value
  }
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    stopResizeRef.current?.()
    const chat = chatOf(event.currentTarget)
    if (!chat) return
    event.preventDefault()
    event.stopPropagation()
    const axis = sideRef.current === 'top' || sideRef.current === 'bottom' ? 'y' : 'x'
    const rect = chat.getBoundingClientRect()
    const startSize = axis === 'y' ? rect.height : rect.width
    resizeRef.current = { pointerId: event.pointerId, axis, start: axis === 'y' ? event.clientY : event.clientX, startSize, size: startSize }
    document.body.classList.add('is-chat-resizing')
    const shield = document.createElement('div')
    shield.className = axis === 'y' ? 'workspace-chat-resize-shield is-row' : 'workspace-chat-resize-shield'
    document.body.append(shield)

    let settled = false
    const finish = (commit: boolean) => {
      if (settled) return
      settled = true
      const current = resizeRef.current
      resizeRef.current = null
      stopResizeRef.current = null
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cancel)
      shield.remove()
      document.body.classList.remove('is-chat-resizing')
      if (commit && current) {
        if (current.axis === 'y') onHeightChangeRef.current?.(current.size)
        else onWidthChangeRef.current(current.size)
      } else if (axis === 'y') {
        if (heightRef.current !== undefined) setChatHeight(heightRef.current)
        else chat.style.removeProperty('height')
      } else if (widthRef.current !== undefined) setChatWidth(widthRef.current)
      else chat.style.removeProperty('width')
    }
    const move = (next: PointerEvent) => {
      const current = resizeRef.current
      if (!current || next.pointerId !== current.pointerId) return
      next.preventDefault()
      const delta = (current.axis === 'y' ? next.clientY : next.clientX) - current.start
      const direction = current.axis === 'y'
        ? (sideRef.current === 'top' ? 1 : -1)
        : (sideRef.current === 'left' ? 1 : -1)
      current.size = current.axis === 'y'
        ? setChatHeight(current.startSize + delta * direction)
        : setChatWidth(current.startSize + delta * direction)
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
    const vertical = side === 'top' || side === 'bottom'
    const grow = vertical ? event.key === 'ArrowDown' : event.key === 'ArrowRight'
    const shrink = vertical ? event.key === 'ArrowUp' : event.key === 'ArrowLeft'
    if (!grow && !shrink) return
    const direction = grow ? 1 : -1
    const panelDirection = side === 'left' || side === 'top' ? direction : -direction
    event.preventDefault()
    const chat = chatOf(event.currentTarget)
    if (vertical) onHeightChangeRef.current?.(setChatHeight((chat?.getBoundingClientRect().height || heightRef.current || MIN_CHAT_HEIGHT) + panelDirection * 24))
    else onWidthChangeRef.current(setChatWidth((chat?.getBoundingClientRect().width || widthRef.current || MIN_CHAT_WIDTH) + panelDirection * 24))
  }

  return (
    <>
      <div
        className="workspace-chat-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label={band ? t('desktopWorkbench.height') : t('desktopWorkbench.width')}
        aria-orientation={band ? 'horizontal' : 'vertical'}
        aria-valuemin={band ? MIN_CHAT_HEIGHT : MIN_CHAT_WIDTH}
        aria-valuemax={measured?.max ?? (band ? MAX_CHAT_HEIGHT : MAX_CHAT_WIDTH)}
        aria-valuenow={measured?.size ?? (band ? height : width)}
        title={band ? t('desktopWorkbench.dragHeight') : t('desktopWorkbench.dragWidth')}
        onKeyDown={resizeWithKeyboard}
        onPointerDown={startResize}
      />
      <div ref={rootRef} className="workspace-chat-dock">
        <button
        id="workspace-chat-dock-handle"
        type="button"
        className={'workspace-chat-dock-handle' + (dragging ? ' is-dragging' : '')}
        aria-label={t('desktopWorkbench.dock')}
        title={t('desktopWorkbench.dockTip')}
        onKeyDown={event => {
          const next = event.key === 'ArrowLeft' ? 'left' : event.key === 'ArrowRight' ? 'right' : event.key === 'ArrowUp' ? 'top' : event.key === 'ArrowDown' ? 'bottom' : null
          if (!next) return
          event.preventDefault()
          onSideChange(next)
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
  const chat = node?.closest('.session-workspace-chat')
  return chat instanceof HTMLElement ? chat : null
}

function moveChat(chat: HTMLElement, body: HTMLElement, x: number, y: number, drag: DragSession, fallback: SessionChatSide, savedWidth?: number, savedHeight?: number) {
  const preview = sideFromPointer(body, x, y, drag, fallback)
  chat.style.position = 'fixed'
  chat.style.zIndex = '2147483645'
  chat.style.left = `${x - drag.offsetX}px`
  chat.style.top = `${y - drag.offsetY}px`
  chat.style.width = `${drag.width}px`
  chat.style.height = `${drag.height}px`
  chat.style.maxHeight = `${drag.height}px`
  paintDockPreview(body, preview, x, savedWidth, savedHeight)
  return preview
}

function clearChatPlacement(chat: HTMLElement | null) {
  if (!chat) return
  for (const property of ['position', 'z-index', 'left', 'top', 'width', 'height', 'max-height']) chat.style.removeProperty(property)
}

function sideFromPointer(body: Element | null, x: number, y: number, drag: DragSession, fallback: SessionChatSide): SessionChatSide {
  if (!body) return fallback
  const rect = body.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return fallback
  // 抓手在左上角。用对话栏中心判断，避免贴着顶边横拖时被误判成贴顶。
  if (drag.width <= 0 || drag.height <= 0) {
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    if (Math.abs(x - centerX) >= Math.abs(y - centerY)) return x < centerX ? 'left' : 'right'
    return y < centerY ? 'top' : 'bottom'
  }
  const centerX = x - drag.offsetX + drag.width / 2
  const centerY = y - drag.offsetY + drag.height / 2
  const dx = Math.min(Math.abs(centerX - rect.left), Math.abs(rect.right - centerX))
  const dy = Math.min(Math.abs(centerY - rect.top), Math.abs(rect.bottom - centerY))
  if (dx < dy) return centerX < rect.left + rect.width / 2 ? 'left' : 'right'
  if (dy < dx) return centerY < rect.top + rect.height / 2 ? 'top' : 'bottom'
  return fallback
}

function paintDockPreview(body: HTMLElement, preview: SessionChatSide, x: number, savedWidth?: number, savedHeight?: number) {
  const bodyRect = body.getBoundingClientRect()
  const content = contentSize(body)
  const horizontal = preview === 'top' || preview === 'bottom'
  if (horizontal) {
    const defaultHeight = Math.min(DEFAULT_CHAT_HEIGHT.max, Math.max(DEFAULT_CHAT_HEIGHT.min, window.innerHeight * DEFAULT_CHAT_HEIGHT.viewport / 100))
    const band = clampTo(savedHeight ?? defaultHeight, content.height, MIN_CHAT_HEIGHT, MAX_CHAT_HEIGHT, MIN_CANVAS_HEIGHT)
    body.style.setProperty('--workspace-chat-dock-preview-band', `${band}px`)
    body.style.setProperty('--workspace-chat-dock-preview-height', `${band}px`)
    body.style.setProperty('--workspace-chat-dock-preview-width', `${Math.max(0, content.width)}px`)
  } else {
    const defaultWidth = Math.min(DEFAULT_CHAT_WIDTH.max, Math.max(DEFAULT_CHAT_WIDTH.min, window.innerWidth * DEFAULT_CHAT_WIDTH.viewport / 100))
    const column = clampTo(savedWidth ?? defaultWidth, content.width, MIN_CHAT_WIDTH, MAX_CHAT_WIDTH, MIN_CANVAS_WIDTH)
    body.style.setProperty('--workspace-chat-dock-preview-width', `${column}px`)
    body.style.setProperty('--workspace-chat-dock-preview-height', `${Math.max(0, content.height)}px`)
    body.style.removeProperty('--workspace-chat-dock-preview-band')
  }
  body.style.setProperty('--workspace-chat-dock-preview-x', `${x}px`)
  body.style.setProperty('--workspace-chat-dock-preview-top', `${bodyRect.top + 8}px`)
  body.classList.add('is-docking')
  body.setAttribute('data-dock-preview', preview)
}

function clampTo(next: number, span: number, min: number, max: number, reserve: number) {
  return Math.round(Math.min(Math.max(min, Math.floor(span - reserve - PANEL_GAP)), max, Math.max(min, next)))
}

function clearDockPreview(node: Element | null) {
  const body = node?.closest('.session-workspace') ?? node
  body?.classList.remove('is-docking')
  body?.removeAttribute('data-dock-preview')
  if (body instanceof HTMLElement) {
    body.style.removeProperty('--workspace-chat-dock-preview-width')
    body.style.removeProperty('--workspace-chat-dock-preview-x')
    body.style.removeProperty('--workspace-chat-dock-preview-top')
    body.style.removeProperty('--workspace-chat-dock-preview-height')
    body.style.removeProperty('--workspace-chat-dock-preview-band')
  }
}

function GripIcon() {
  return (
    <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
      {[2, 5, 8].flatMap(y => [2.5, 7.5].map(x => <circle key={`${x}-${y}`} cx={x} cy={y + 2} r="1.15" fill="currentColor" />))}
    </svg>
  )
}
