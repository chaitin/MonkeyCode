import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useSessions, type ViewMessage } from './store'
import { activeOutlineIndex, dotFor, dotIndices, MIN_OUTLINE_TURNS, nearBottom, outlineEntries, pageOffset, type OutlineEntry } from './outline'
import './conversation-outline.css'

// 对话大纲导航轨：参考 beUI MessageScroller 的 PreviewRail，按用户轮次显示长短刻度与跟随预览。
// 悬停、键盘聚焦或触屏点击显示单轮摘要；不提供第二套完整大纲。跨历史区间的跳转仍交给消息流。
// 轮次列表由运行时给出（整个会话），本地刚发出的消息追加在末尾；已加载的历史页只是其中一段，
// 消息行由 TranscriptView 打上 data-message-id / data-role，这里只在传入的容器里找它们，不改消息流本身。
// 组件根是一条固定宽度的列，刻度只以它为定位基准：消息流里的绝对定位元素不能落到外层容器上，否则会撑出多余的滚动。
// 跳转交给消息流去滚（它掌握贴底锁），这里只做测量和高亮；测量只读滚动容器，不用 scrollIntoView。
// 当前轮按序号记而不是按消息 id：一轮结束后本地消息 id 会换成运行时的 id，序号不变，高亮不会先空一帧再回来。
// 测量放在普通 effect 里：整页一次性挂载时，子组件的布局效果先于父级容器的 ref 赋值执行，那时还找不到滚动容器。

const NO_MESSAGES: ViewMessage[] = []
/** 参考线：视口顶部往下这段距离内开始的轮次算作当前轮 */
const ACTIVE_LINE_RATIO = 1 / 3
const ACTIVE_LINE_MAX = 160
/** 点击跳转后的平滑滚动期间不跟随中间位置改高亮，超过这个时间仍没到达就恢复跟随 */
const JUMP_SETTLE_MS = 1200
/** 短暂离开刻度时保留预览，避免指针跨过按钮间隙就闪烁 */
const CLOSE_DELAY_MS = 120
const SCROLLER = '.chat-scroll'
const USER_ROWS = '[data-message-id][data-role="user"]'

interface ConversationOutlineProps {
  sessionId: string
  /** 包含消息流滚动容器的元素；跳转与跟随都在它里面找消息行 */
  transcriptRef: RefObject<HTMLElement | null>
}

const rowsOf = (scroller: HTMLElement) => Array.from(scroller.querySelectorAll<HTMLElement>(USER_ROWS))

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
  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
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
  }, [shown, sessionId])

  // 点击外部只关闭导航浮层，不吞掉正文或输入框本来的操作。
  useEffect(() => {
    if (!pinned && !hovered && !focused) return
    const dismiss = () => {
      window.clearTimeout(closeTimer.current)
      setHovered(null)
      setFocused(null)
      setPinned(null)
    }
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) dismiss()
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
  }, [pinned, hovered, focused])

  const dots = dotIndices(entries.length)
  const activeDot = dotFor(dots, active)
  const displayedId = hovered ?? pinned ?? focused
  const previewIndex = entries.findIndex(entry => entry.id === displayedId)
  const preview = entries[previewIndex]
  const highlightedDot = dots.findIndex(index => entries[index].id === displayedId)

  // 卡片跟随刻度，但不能越出正文区的上下边界；窗口缩放时重新测量。
  useEffect(() => {
    const root = rootRef.current
    if (!root || !displayedId) return
    const measure = () => {
      const tick = Array.from(root.querySelectorAll<HTMLElement>('[data-outline-id]')).find(node => node.dataset.outlineId === displayedId)
      if (!tick) return
      const bounds = tick.getBoundingClientRect()
      root.style.setProperty('--outline-preview-y', `${bounds.top + bounds.height / 2 - root.getBoundingClientRect().top}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [displayedId, entries])

  // 轮次不够时也占住这条列，正文宽度不随导航轨的出现而变化
  if (!shown) return <div className="conversation-outline" aria-hidden="true" />

  const showPreview = (id: string) => {
    window.clearTimeout(closeTimer.current)
    setHovered(id)
  }
  const hidePreview = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setHovered(null), CLOSE_DELAY_MS)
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

  return (
    <div
      ref={rootRef}
      className="conversation-outline"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(null)
          setPinned(null)
        }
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
                  data-hovered={entry.id === displayedId || undefined}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== 'touch' && event.buttons === 0) showPreview(entry.id)
                  }}
                  onPointerLeave={(event) => {
                    if (event.pointerType !== 'touch') hidePreview()
                  }}
                  onPointerDown={(event) => {
                    pointerType.current = event.pointerType
                    setFocused(null)
                  }}
                  onPointerCancel={() => { pointerType.current = null }}
                  onKeyDown={() => { pointerType.current = null }}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(':focus-visible')) setFocused(entry.id)
                  }}
                  onBlur={() => setFocused(null)}
                  onClick={() => {
                    window.clearTimeout(closeTimer.current)
                    if (pointerType.current && pointerType.current !== 'mouse') setPinned(entry.id)
                    pointerType.current = null
                    jumpTo(index)
                  }}
                >
                  <span aria-hidden="true" style={{ transform: `scaleX(${scale})` }} />
                </button>
              </li>
            )
          })}
        </ol>
      </div>
      {preview && (
        <div className="conversation-outline-preview" aria-hidden="true">
          <div className="conversation-outline-preview-meta">
            <span>{previewIndex + 1} / {entries.length}</span>
            <span>{time(preview.at)}</span>
          </div>
          <p className="conversation-outline-preview-title">{label(preview)}</p>
        </div>
      )}
    </div>
  )
}
