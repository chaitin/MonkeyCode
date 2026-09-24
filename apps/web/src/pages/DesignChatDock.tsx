import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DesignChatSide } from '@/shared/prefs/store'

// 六个点就是唯一的拖动入口：按住后对话栏立即跟随指针，松手停到对应一侧。
export function DesignChatDock({ side, onSideChange }: {
  side: DesignChatSide
  onSideChange(side: DesignChatSide): void
}) {
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<HTMLButtonElement>(null)
  const pointerRef = useRef<number | null>(null)
  const previewRef = useRef<DesignChatSide>(side)

  useEffect(() => () => clearDockPreview(rootRef.current), [])

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    pointerRef.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const body = event.currentTarget.closest('.design-session-body')
    const preview = sideFromPointer(body, event.clientX, side)
    previewRef.current = preview
    paintDockPreview(body, preview, event.clientX)
    setDrag({ x: event.clientX, y: event.clientY })
  }

  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pointerRef.current !== event.pointerId) return
    const body = event.currentTarget.closest('.design-session-body')
    const preview = sideFromPointer(body, event.clientX, side)
    previewRef.current = preview
    paintDockPreview(body, preview, event.clientX)
    setDrag({ x: event.clientX, y: event.clientY })
  }

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pointerRef.current !== event.pointerId) return
    pointerRef.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const body = event.currentTarget.closest('.design-session-body')
    const next = previewRef.current
    clearDockPreview(body)
    setDrag(null)
    if (next !== side) onSideChange(next)
  }

  return (
    <div ref={rootRef} className="design-chat-dock">
      <button
        ref={handleRef}
        id="design-chat-dock-handle"
        type="button"
        className={'design-chat-dock-handle' + (drag ? ' is-dragging' : '')}
        aria-label="拖动对话栏到左侧或右侧"
        title="拖到左侧或右侧"
        style={drag ? { position: 'fixed', left: drag.x, top: drag.y, zIndex: 80, transform: 'translate(-50%, -50%)' } : undefined}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          onSideChange(event.key === 'ArrowLeft' ? 'left' : 'right')
        }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <GripIcon />
      </button>
    </div>
  )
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
