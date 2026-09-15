import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useSessions, type ViewMessage } from './store'
import { activeOutlineIndex, dotFor, dotIndices, MIN_OUTLINE_TURNS, nearBottom, outlineEntries, pageOffset, type OutlineEntry } from './outline'
import './conversation-outline.css'

// 对话大纲导航轨：贴在消息流左侧，整个会话每条用户消息一个圆点（超过上限时均匀抽样），当前轮高亮并跟随滚动位置；
// 悬停或聚焦时弹出大纲列表并定位到当前轮，点击圆点或条目滚到对应消息，不在已加载区间里的先从那一轮起点读一页再滚。
// 轮次列表由运行时给出（整个会话），本地刚发出的消息追加在末尾；已加载的历史页只是其中一段，
// 消息行由 TranscriptView 打上 data-message-id / data-role，这里只在传入的容器里找它们，不改消息流本身。
// 组件根是一条固定宽度的列，圆点只以它为定位基准：消息流里的绝对定位元素不能落到外层容器上，否则会撑出多余的滚动。
// 跳转交给消息流去滚（它掌握贴底锁），这里只做测量和高亮；测量只读滚动容器，不用 scrollIntoView。
// 当前轮按序号记而不是按消息 id：一轮结束后本地消息 id 会换成运行时的 id，序号不变，高亮不会先空一帧再回来。
// 测量放在普通 effect 里：整页一次性挂载时，子组件的布局效果先于父级容器的 ref 赋值执行，那时还找不到滚动容器。

const NO_MESSAGES: ViewMessage[] = []
/** 参考线：视口顶部往下这段距离内开始的轮次算作当前轮 */
const ACTIVE_LINE_RATIO = 1 / 3
const ACTIVE_LINE_MAX = 160
/** 点击跳转后的平滑滚动期间不跟随中间位置改高亮，超过这个时间仍没到达就恢复跟随 */
const JUMP_SETTLE_MS = 1200
/** 鼠标从圆点挪到弹层要跨过一小段空隙，关闭延后一点，避免中途闪一下 */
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
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const listRef = useRef<HTMLElement>(null)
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

  // 弹层打开或当前轮变化时把当前条滚进列表可视区；已经可见时不动
  useEffect(() => {
    const list = listRef.current
    const item = open ? list?.querySelector<HTMLElement>('[aria-current="true"]') : null
    if (!list || !item) return
    const bounds = list.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    if (rect.top < bounds.top) list.scrollTop -= bounds.top - rect.top
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  }, [open, active])

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  // 弹层收起时条目会直接卸载，不会触发 mouseleave：这里把悬停态一起清掉，圆点不会停在放大的状态
  useEffect(() => {
    if (!open) setHovered(null)
  }, [open])

  // 轮次不够时也占住这条列，正文宽度不随导航轨的出现而变化
  if (!shown) return <div className="conversation-outline" aria-hidden="true" />

  const show = () => {
    window.clearTimeout(closeTimer.current)
    setOpen(true)
  }
  const hide = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS)
  }
  const dots = dotIndices(entries.length)
  const activeDot = dotFor(dots, active)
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
    <div className="conversation-outline">
      <div
        className="conversation-outline-rail"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hide()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
          }
        }}
      >
        <ol className="conversation-outline-dots" aria-label={t('outline.title')}>
          {dots.map((index) => {
            const entry = entries[index]
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  className="conversation-outline-dot"
                  aria-label={label(entry)}
                  aria-current={index === activeDot ? 'true' : undefined}
                  data-hovered={entry.id === hovered || undefined}
                  onMouseEnter={() => setHovered(entry.id)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => jumpTo(index)}
                >
                  <span aria-hidden="true" />
                </button>
              </li>
            )
          })}
        </ol>
        {open && (
          <div className="conversation-outline-panel">
            <nav ref={listRef} className="conversation-outline-body" aria-label={t('outline.title')}>
              <ol className="conversation-outline-list">
                {entries.map((entry, index) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className="conversation-outline-entry"
                      aria-current={index === active ? 'true' : undefined}
                      data-hovered={entry.id === hovered || undefined}
                      title={label(entry)}
                      onMouseEnter={() => setHovered(entry.id)}
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        jumpTo(index)
                        setOpen(false)
                      }}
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
    </div>
  )
}
