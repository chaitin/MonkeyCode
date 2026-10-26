import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useSessions, type ViewMessage } from './store'
import { activeOutlineIndex, dotFor, dotIndices, MIN_OUTLINE_TURNS, nearBottom, outlineEntries, pageOffset, type OutlineEntry } from './outline'
import './conversation-outline.css'

// 对话大纲：左侧刻度标位置，悬停、键盘聚焦或触屏点击展开完整轮次列表。
// 刻度最多抽样十几格；列表列出整个会话的每一轮，才能按问题原文找回，而不是一格一格试。
// 点刻度或列表行都交给消息流去滚（它掌握贴底锁）；不在已加载区间里的先按游标换区间。
// 组件根是一条固定宽度的列，刻度和列表只以它为定位基准：消息流里的绝对定位元素不能落到外层容器上。
// 当前轮按序号记而不是按消息 id：一轮结束后本地消息 id 会换成运行时的 id，序号不变，高亮不会先空一帧再回来。
// 测量放在普通 effect 里：整页一次性挂载时，子组件的布局效果先于父级容器的 ref 赋值执行，那时还找不到滚动容器。

const NO_MESSAGES: ViewMessage[] = []
/** 参考线：视口顶部往下这段距离内开始的轮次算作当前轮 */
const ACTIVE_LINE_RATIO = 1 / 3
const ACTIVE_LINE_MAX = 160
/** 点击跳转后的平滑滚动期间不跟随中间位置改高亮，超过这个时间仍没到达就恢复跟随 */
const JUMP_SETTLE_MS = 1200
/** 指针从刻度挪到列表要跨过一小段空隙，关闭延后一点，避免中途闪一下 */
const CLOSE_DELAY_MS = 120
const SCROLLER = '.chat-scroll'
const USER_ROWS = '[data-message-id][data-role="user"]'

interface ConversationOutlineProps {
  sessionId: string
  /** 包含消息流滚动容器的元素；跳转与跟随都在它里面找消息行 */
  transcriptRef: RefObject<HTMLElement | null>
}

const rowsOf = (scroller: HTMLElement) => Array.from(scroller.querySelectorAll<HTMLElement>(USER_ROWS))
/** jsdom 里 relatedTarget 可能不是 Node，直接 contains 会抛，不能用来判断指针是否还在大纲里 */
const nodeOf = (target: EventTarget | null) => target instanceof Node ? target : null

export function ConversationOutline({ sessionId, transcriptRef }: ConversationOutlineProps) {
  const { t, i18n } = useTranslation()
  const entries = useSessions(
    useShallow((s) => {
      const view = s.views[sessionId]
      return outlineEntries(view?.outline, view?.messages ?? NO_MESSAGES)
    }),
  )
  const outlineLoaded = useSessions((s) => s.views[sessionId]?.outline !== undefined)
  const loadOutline = useSessions((s) => s.loadOutline)
  const revealMessage = useSessions((s) => s.revealMessage)
  const [active, setActive] = useState(-1)
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLElement>(null)
  const pointerType = useRef<string | null>(null)
  const closeTimer = useRef(0)
  const jump = useRef<{ index: number; until: number } | null>(null)
  const scroller = () => transcriptRef.current?.querySelector<HTMLElement>(SCROLLER) ?? null

  // 会话页打开时取整个会话的轮次；之后每次历史页更新由 store 刷新
  useEffect(() => {
    if (!outlineLoaded) void loadOutline(sessionId)
  }, [sessionId, outlineLoaded, loadOutline])

  const shown = entries.length >= MIN_OUTLINE_TURNS

  useEffect(() => {
    const el = scroller()
    if (!el || !shown) return
    let frame = 0
    const measure = () => {
      frame = 0
      const rows = rowsOf(el)
      const viewport = el.getBoundingClientRect()
      const line = viewport.top + Math.min(viewport.height * ACTIVE_LINE_RATIO, ACTIVE_LINE_MAX)
      const atBottom = nearBottom(el.scrollTop, el.clientHeight, el.scrollHeight)
      const local = activeOutlineIndex(rows.map((row) => row.getBoundingClientRect().top), line, atBottom)
      const index = local >= 0 ? pageOffset(entries, rows.map((row) => row.dataset.messageId ?? '')) + local : -1
      const pending = jump.current
      if (pending && index !== pending.index && Date.now() < pending.until) return
      jump.current = null
      setActive(index)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    el.addEventListener('scroll', schedule, { passive: true })
    return () => {
      el.removeEventListener('scroll', schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [transcriptRef, sessionId, entries, shown])

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  useEffect(() => {
    window.clearTimeout(closeTimer.current)
    setHovered(null)
    setFocused(null)
    setPinned(null)
    setOpen(false)
  }, [shown, sessionId])

  // 列表收起时条目会直接卸载，不会触发离开事件：悬停态一起清掉，刻度不会停在拉长的状态
  useEffect(() => {
    if (!open) setHovered(null)
  }, [open])

  const dots = dotIndices(entries.length)
  const activeDot = dotFor(dots, active)
  const displayedId = hovered ?? pinned ?? focused
  const displayedIndex = entries.findIndex(entry => entry.id === displayedId)
  const nearestTick = displayedIndex >= 0 ? dotFor(dots, displayedIndex) : -1
  const highlightedDot = nearestTick < 0 ? -1 : dots.indexOf(nearestTick)

  // 打开或换高亮时，把正在看的那一行滚进列表；已经可见就不动。没有悬停行时用当前轮。
  useEffect(() => {
    const list = listRef.current
    if (!open || !list) return
    const item = (displayedId
      ? Array.from(list.querySelectorAll<HTMLElement>('[data-outline-id]')).find(node => node.dataset.outlineId === displayedId)
      : null) ?? list.querySelector<HTMLElement>('[aria-current="true"]')
    if (!item) return
    const bounds = list.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    if (rect.top < bounds.top) list.scrollTop -= bounds.top - rect.top
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  }, [open, active, displayedId, entries])

  // 点击外部或 Escape 只收起大纲，不吞掉正文或输入框本来的操作。
  useEffect(() => {
    if (!open) return
    const dismiss = () => {
      window.clearTimeout(closeTimer.current)
      setOpen(false)
      setHovered(null)
      setFocused(null)
      setPinned(null)
    }
    const outside = (event: PointerEvent) => {
      const target = nodeOf(event.target)
      if (!target || !rootRef.current?.contains(target)) dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  // 轮次不够时也占住这条列，正文宽度不随导航轨的出现而变化
  if (!shown) return <div className="conversation-outline" aria-hidden="true" />

  const show = () => {
    window.clearTimeout(closeTimer.current)
    setOpen(true)
  }
  const hide = () => {
    if (pinned) return
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS)
  }
  const label = (entry: OutlineEntry) => entry.text || t('outline.attachments', { count: entry.attachments })
  // 当天只显示时分；跨天的会话带上月日，和消息流里的日期分隔线对应
  const time = (at: number) => {
    const date = new Date(at)
    if (!Number.isFinite(at) || Number.isNaN(date.getTime())) return ''
    const now = new Date()
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
    return sameDay
      ? date.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      : date.toLocaleString(i18n.language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  }
  // 滚动由消息流执行：它掌握贴底锁，能先解锁再滚；不在已加载区间里的先按游标换区间
  const jumpTo = (index: number) => {
    const entry = entries[index]
    if (!entry) return
    jump.current = { index, until: Date.now() + JUMP_SETTLE_MS }
    setActive(index)
    revealMessage(sessionId, entry.id, entry.cursor)
  }
  const closeAfterJump = (index: number) => {
    window.clearTimeout(closeTimer.current)
    pointerType.current = null
    jumpTo(index)
    setOpen(false)
    setPinned(null)
  }

  return (
    <div
      ref={rootRef}
      className="conversation-outline"
      onMouseEnter={show}
      onMouseLeave={hide}
      onBlur={(event) => {
        const next = nodeOf(event.relatedTarget)
        if (next && event.currentTarget.contains(next)) return
        setFocused(null)
        if (!pinned) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setPinned(null)
      }}
    >
      <div className="conversation-outline-rail">
        <ol className="conversation-outline-dots" aria-label={t('outline.title')}>
          {dots.map((index, railIndex) => {
            const entry = entries[index]
            const distance = highlightedDot < 0 ? Infinity : Math.abs(railIndex - highlightedDot)
            const scale = distance === 0 ? 1 : distance === 1 ? 0.68 : distance === 2 ? 0.44 : 0.25
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  className="conversation-outline-dot"
                  data-outline-id={entry.id}
                  aria-label={label(entry)}
                  aria-current={index === activeDot ? 'true' : undefined}
                  aria-expanded={open}
                  data-hovered={entry.id === displayedId || undefined}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'touch' || event.buttons !== 0) return
                    show()
                    setHovered(entry.id)
                  }}
                  onPointerLeave={(event) => {
                    if (event.pointerType === 'touch') return
                    const next = nodeOf(event.relatedTarget)
                    if (next && rootRef.current?.contains(next)) return
                    setHovered(null)
                    hide()
                  }}
                  onPointerDown={(event) => {
                    pointerType.current = event.pointerType
                    setFocused(null)
                  }}
                  onPointerCancel={() => { pointerType.current = null }}
                  onKeyDown={() => { pointerType.current = null }}
                  onFocus={(event) => {
                    if (!event.currentTarget.matches(':focus-visible')) return
                    show()
                    setFocused(entry.id)
                  }}
                  onBlur={() => setFocused(null)}
                  onClick={() => {
                    window.clearTimeout(closeTimer.current)
                    const touch = pointerType.current != null && pointerType.current !== 'mouse'
                    if (touch && pinned !== entry.id) {
                      pointerType.current = null
                      setPinned(entry.id)
                      setHovered(entry.id)
                      setOpen(true)
                      return
                    }
                    closeAfterJump(index)
                  }}
                >
                  <span aria-hidden="true" style={{ transform: `scaleX(${scale})` }} />
                </button>
              </li>
            )
          })}
        </ol>
      </div>
      {open && (
        <div className="conversation-outline-panel" onMouseEnter={show}>
          <nav ref={listRef} className="conversation-outline-body" aria-label={t('outline.title')}>
            <ol className="conversation-outline-list">
              {entries.map((entry, index) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className="conversation-outline-entry"
                    data-outline-id={entry.id}
                    aria-current={index === active ? 'true' : undefined}
                    data-hovered={entry.id === displayedId || undefined}
                    title={label(entry)}
                    onMouseEnter={() => setHovered(entry.id)}
                    onFocus={() => setFocused(entry.id)}
                    onClick={() => closeAfterJump(index)}
                  >
                    <span>{label(entry)}</span>
                    {time(entry.at) && <time className="conversation-outline-time" dateTime={new Date(entry.at).toISOString()}>{time(entry.at)}</time>}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        </div>
      )}
    </div>
  )
}
