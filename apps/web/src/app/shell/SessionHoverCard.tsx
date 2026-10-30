/**
 * [INPUT]: 依赖悬停卡片计算、当前窗口目标和会话行传入的标题、项目与设计类型。
 * [OUTPUT]: 在会话行外侧浮出信息卡，展示完整标题、设备、分类和更新时间；移入卡片保持显示。
 * [POS]: 侧栏会话行的悬停说明；不替代行菜单，调用方标记菜单打开后在绘制前收起。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Calendar03Icon, ComputerIcon } from '@hugeicons/core-free-icons'
import * as hostApi from '@/services/host'
import {
  formatSessionStamp,
  placeSessionHoverCard,
  sessionHoverCategory,
  sessionHoverLocation,
  SESSION_HOVER_DESIGN_KEYS,
  type HoverCardRect,
} from './session-hover-card'

const OPEN_DELAY = 320
const CLOSE_DELAY = 140

let hoverSerial = 0
let openSerial = 0

function pointerCanHover() {
  try {
    if (typeof window.matchMedia !== 'function') return true
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches
  } catch {
    return true
  }
}

function readExecutionTarget(): { transport?: string; name?: string } | null {
  const read = (hostApi as { windowTarget?: () => { transport?: string; name?: string } | null }).windowTarget
  if (typeof read !== 'function') return null
  try { return read() } catch { return null }
}

/** 同一时刻只留一张卡。已经有卡时，移到下一行不再重新等待，避免列表里一闪一闪。 */
export function useSessionHoverCard(disabled: boolean) {
  const serial = useRef(0)
  const overRow = useRef(false)
  const overCard = useRef(false)
  const disabledRef = useRef(disabled)
  const openTimer = useRef(0)
  const closeTimer = useRef(0)
  const [anchor, setAnchor] = useState<HoverCardRect | null>(null)
  disabledRef.current = disabled

  const forget = () => {
    if (openSerial === serial.current) openSerial = 0
  }

  const close = () => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    setAnchor(null)
    forget()
  }

  // 菜单打开和卡片收起要赶在同一次绘制前完成，否则标题卡会在菜单后面闪出来。
  useLayoutEffect(() => {
    if (disabled) close()
  }, [disabled])

  useEffect(() => () => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    forget()
  }, [])

  useEffect(() => {
    if (!anchor) return
    const onMove = () => close()
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [anchor])

  const scheduleClose = () => {
    window.clearTimeout(openTimer.current)
    closeTimer.current = window.setTimeout(() => {
      if (overRow.current || overCard.current) return
      close()
    }, CLOSE_DELAY)
  }

  const show = (element: HTMLElement, delay: number) => {
    if (disabledRef.current) return
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    const mine = ++hoverSerial
    serial.current = mine
    openTimer.current = window.setTimeout(() => {
      if (disabledRef.current || hoverSerial !== mine) return
      const rect = element.getBoundingClientRect()
      openSerial = mine
      setAnchor({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height })
    }, delay)
  }

  return {
    anchor,
    onRowEnter(element: HTMLElement) {
      overRow.current = true
      if (!pointerCanHover()) return
      const warm = openSerial !== 0 && openSerial !== serial.current
      show(element, warm ? 0 : OPEN_DELAY)
    },
    onRowLeave() {
      overRow.current = false
      scheduleClose()
    },
    onRowBlur() {
      scheduleClose()
    },
    onRowFocus(element: HTMLElement) {
      show(element, 0)
    },
    onCardEnter() {
      overCard.current = true
      window.clearTimeout(closeTimer.current)
    },
    onCardLeave() {
      overCard.current = false
      scheduleClose()
    },
  }
}

export function SessionHoverCard({ id, anchor, title, projectName, designType, updatedAt, onPointerEnter, onPointerLeave }: {
  id: string
  anchor: HoverCardRect
  title: string
  projectName?: string
  designType?: string
  updatedAt: string
  onPointerEnter(): void
  onPointerLeave(): void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const [placed, setPlaced] = useState<{ left: number; top: number; side: string } | null>(null)
  const key = designType ? SESSION_HOVER_DESIGN_KEYS[designType] : undefined
  const category = sessionHoverCategory({
    projectName,
    designType,
    labels: key && designType ? { [designType]: t(key) } : {},
    designFallback: t('design.designTask'),
    standardLabel: t('design.standardTask'),
  })
  const location = sessionHoverLocation(readExecutionTarget(), t('settings.remoteAccess.thisComputer'))
  const stamp = formatSessionStamp(updatedAt)
  const updated = stamp ? t('nav.sessionUpdated', { time: stamp }) : ''

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const next = placeSessionHoverCard(anchor, { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight })
    setPlaced(current => current && current.left === next.left && current.top === next.top && current.side === next.side ? current : next)
  }, [anchor, title, category, location, updated])

  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className="sidebar-session-card"
      data-side={placed?.side}
      data-placed={placed ? '' : undefined}
      style={{ left: placed?.left ?? 0, top: placed?.top ?? 0, visibility: placed ? 'visible' : 'hidden' }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <p className="sidebar-session-card-title">{title}</p>
      <div className="sidebar-session-card-row">
        <HugeiconsIcon icon={ComputerIcon} size={14} strokeWidth={1.6} aria-hidden="true" />
        <span className="sidebar-session-card-location">{location}</span>
        <span className="sidebar-session-card-tag">{category}</span>
      </div>
      {updated && (
        <div className="sidebar-session-card-row">
          <HugeiconsIcon icon={Calendar03Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
          <span>{updated}</span>
        </div>
      )}
    </div>,
    document.body,
  )
}
