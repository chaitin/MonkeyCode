/**
 * [INPUT]: 依赖正文引用动作、消息时间、工具投影、共用最终答复分界、外层过程展开状态、会话活动、界面语言、反馈回调和时长格式化。
 * [OUTPUT]: 用户发送时间和助手结束时间共用本地日期规则，跨日带月日，跨年带年份，与日期分隔一起在午夜更新。区分回复分段与最终结束，正文未到时仍能显示运行反馈；活动行只展示状态和整轮用时，等待模型时变黄，省略文本可悬停查看。准备阶段不沿用旧回复用时，进入模型调用时重新计算等待时间。
 * 用户消息复制只取正文，助手答复保留引用的设计偏好示例。
 * [POS]: 会话消息页脚与唯一运行活动行；完成回复按外层过程展开状态复制，收起只取最终答复，展开包含过程正文；分段或无最终答复时保留已有正文，用户消息始终复制完整原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, Comment01Icon, Copy01Icon, Edit02Icon, QuoteIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import type { ViewMessage, ViewToolCall } from './store'
import { userMessageBody } from './transcript'
import { completedReplyStart, groupAssistantParts } from './message-blocks'
import { formatDuration } from './duration'
import type { ReplyActivity } from './reply-activity'
import './message-metadata.css'
import { ChatForkButton } from './ChatForkButton'

function messageDate(at: number | undefined): Date | null {
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? null : date
}

export function messageDay(at: number | undefined): string | undefined {
  const date = messageDate(at)
  return date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : undefined
}

function calendarDateOptions(date: Date, today: Date): Intl.DateTimeFormatOptions {
  return { year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' }
}

// 同一窗口的消息共享一个午夜定时器。页面恢复可见时按设备时钟重新校准。
const dayListeners = new Set<() => void>()
let midnightTimer: ReturnType<typeof setTimeout>
function scheduleMidnight() {
  clearTimeout(midnightTimer)
  const now = Date.now()
  const midnight = new Date(now).setHours(24, 0, 0, 0)
  midnightTimer = setTimeout(refreshDay, midnight - now)
}
function refreshDay() {
  scheduleMidnight()
  for (const notify of dayListeners) notify()
}
function subscribeDay(notify: () => void) {
  dayListeners.add(notify)
  if (dayListeners.size === 1) {
    scheduleMidnight()
    document.addEventListener('visibilitychange', refreshDay)
  }
  return () => {
    dayListeners.delete(notify)
    if (!dayListeners.size) {
      clearTimeout(midnightTimer)
      document.removeEventListener('visibilitychange', refreshDay)
    }
  }
}
const localDayStart = () => new Date().setHours(0, 0, 0, 0)
function useToday() {
  return new Date(useSyncExternalStore(subscribeDay, localDayStart, localDayStart))
}

export function MessageDateSeparator({ at }: { at: number }) {
  const { t, i18n } = useTranslation()
  const now = useToday()
  const date = messageDate(at)
  if (!date) return null
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const day = messageDay(at)
  const label = day === messageDay(now.getTime())
    ? t('nav.today')
    : day === messageDay(yesterday.getTime())
      ? t('nav.yesterday')
      : date.toLocaleDateString(i18n.language, calendarDateOptions(date, now))
  return (
    <div className="message-date-separator">
      <time dateTime={day}>{label}</time>
    </div>
  )
}

/** 助手回复的用时：runtime 记录的起止之差；旧记录和用户消息没有 */
export function replyDuration(message: ViewMessage): number | undefined {
  return message.role === 'assistant' && message.startedAt !== undefined && message.endedAt !== undefined ? Math.max(0, message.endedAt - message.startedAt) : undefined
}

/** 没有新内容多久算在等模型：工具在跑、在等用户回应时不算 */
export const STALL_MS = 20_000

/**
 * 运行中的回复末尾：活动行。外圈绕亮的九宫格 + 跟着阶段走的动词 + 整轮用时。
 * 没有新内容超过 STALL_MS 时改说"等待模型响应"并变黄，不追加等待计时或停止建议。
 * 整轮用时 = runtime 记录的（最后一段内容时间 − 起点）+ 最后一段内容到达后本机经过的时间：两段各在自己的时钟里算，
 * 远程运行时与本机的时钟偏差进不来。等待阈值从新内容、工具跑完、用户回应完重新起算。
 * 在等用户授权或回答时没有东西在跑：九宫格停下、动词不扫光，只静态说明在等谁。
 * 每秒只重渲染这一行，正文是 memo 过的不跟着重画；回复结束后同一位置换成带用时的页脚。
 */
export function MessageActivity({ message, activity, attention, stage }: {
  message?: ViewMessage
  activity: ReplyActivity
  /** 在等用户授权或回答：说清楚需要用户做什么。 */
  attention?: 'awaitingApproval' | 'awaitingInput'
  /** 客户端还在做的准备步骤。交出去之后不传，不能拿它冒充模型已经开口。 */
  stage?: 'session' | 'skill' | 'files' | 'resources'
}) {
  const { t, i18n } = useTranslation()
  // 最后一段内容在本机到达的时刻：at 变了才重新记
  const at = message?.at
  const seen = useMemo(() => ({ at, client: Date.now() }), [at])
  // 安静从什么时候算起：新内容、工具跑完、用户回应完都重新算
  const quietSince = useMemo(() => Date.now(), [at, message?.id, stage, activity.busy, attention])
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])
  const now = Date.now()
  const stalled = !attention && !stage && !activity.busy && now - quietSince >= STALL_MS
  const { phase } = activity
  const verb = stage ? t('session.activity.stage.' + stage)
    : attention ? t('composer.activity.' + attention)
    : stalled ? t('session.activity.waiting')
    : phase.kind === 'tool' ? t('session.activity.tool', { action: t('tools.actions.' + phase.action) })
    : t('session.activity.' + phase.kind)
  // 正在跑就至少显示 1 秒，不说“不到 1 秒”
  const elapsed = stage || message?.endedAt !== undefined || message?.startedAt === undefined || seen.at === undefined ? undefined : Math.max(1000, Math.max(0, seen.at - message.startedAt) + Math.max(0, now - seen.client))
  return (
    <div className="message-footer message-activity" data-role="assistant" data-stalled={stalled || undefined} data-paused={attention ? '' : undefined} role="status">
      <span className="activity-glyph" aria-hidden="true"><i /><i /><i /><i /><i data-hole="" /><i /><i /><i /><i /></span>
      <span className="message-activity-status">
        <span className={'message-activity-verb' + (attention ? '' : ' activity-shine')} title={verb}>{verb}</span>
        {elapsed !== undefined && <span className="message-activity-time">{formatDuration(elapsed, t, i18n.language)}</span>}
      </span>
    </div>
  )
}

const clockOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const

function MessageTime({ date, message, continued }: { date: Date; message: ViewMessage; continued: boolean }) {
  const { t, i18n } = useTranslation()
  const today = useToday()
  const reply = message.role === 'assistant'
  if (reply && message.endedAt === undefined) return date.toLocaleTimeString(i18n.language, clockOptions)
  const time = date.toLocaleString(i18n.language, {
    ...(date.toDateString() !== today.toDateString() && calendarDateOptions(date, today)),
    ...clockOptions,
  })
  return reply ? t(continued ? 'session.segmentEndedAt' : 'session.endedAt', { time }) : time
}

/** 一轮回复只提供一个复制入口；按外层过程状态取正文，保留 Markdown 和代码，用户消息仍复制完整原文。 */
export function MessageFooter({ source, message, toolCalls = {}, historyOpen = false, continued = false, onReuse, onResend, onQuote, onFeedback }: { source?: string; message: ViewMessage; toolCalls?: Record<string, ViewToolCall>; historyOpen?: boolean; continued?: boolean; onReuse?: (message: ViewMessage) => void; onResend?: (message: ViewMessage) => void; onQuote?: () => void; onFeedback?: () => void }) {
  const { t, i18n } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [copying, setCopying] = useState(false)
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  // 补充指令会结束前一段回复，但不结束任务；未收到结束时间时只显示时刻，不推断已完成。
  const reply = message.role === 'assistant'
  const date = messageDate(reply ? message.endedAt ?? message.at : message.at)
  const canFork = source && reply && !continued && message.endedAt !== undefined && !message.forkBlocked
  const duration = replyDuration(message)
  const steer = message.origin?.type === 'steer' ? message.origin : undefined
  let copyParts = message.parts
  if (reply && message.endedAt !== undefined && !continued && !historyOpen) {
    const blocks = groupAssistantParts(message.parts, toolCalls)
    const finalIndex = completedReplyStart(blocks, true)
    if (finalIndex > 0) copyParts = message.parts.slice(blocks[finalIndex].index)
  }
  const text = copyParts.flatMap(part => part.type === 'text' ? [(message.role === 'user' ? userMessageBody(part.text) : part.text).trim()] : []).filter(Boolean).join('\n\n')
  const label = t(`session.${state === 'copied' ? 'copied' : state === 'failed' ? 'copyFailed' : 'copy'}`)
  const fullTime = date?.toLocaleString(i18n.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

  const copy = async () => {
    setCopying(true)
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      setState('failed')
    } finally {
      setCopying(false)
    }
  }

  if (!date && !text) return null
  const metadata = <>
      {steer && <span className="message-steer" role="status" title={t(`session.steer.${steer.state}Hint`)}>
        {t(`session.steer.${steer.state}`)}
      </span>}
      {steer?.state === 'deferred' && onResend && <Button type="button" variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => onResend(message)}>{t('session.steer.sendAsNew')}</Button>}
      {date && (
        <Tooltip>
          <TooltipTrigger render={<time dateTime={date.toISOString()} aria-label={fullTime} tabIndex={0} className="message-time rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>
            <MessageTime date={date} message={message} continued={continued} />
          </TooltipTrigger>
          <TooltipContent side="bottom" align={message.role === 'user' ? 'end' : 'start'} className="whitespace-nowrap">
            {fullTime}
          </TooltipContent>
        </Tooltip>
      )}
      {duration !== undefined && <span className="message-duration">{t('session.duration.label', { duration: formatDuration(duration, t, i18n.language) })}</span>}
    </>
  const actions = <>
      {text && onQuote && <Tooltip><TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="message-action" aria-label={t('quote.message')} onClick={onQuote} />}><HugeiconsIcon icon={QuoteIcon} size={16} className="size-4" strokeWidth={1.6} aria-hidden="true" /></TooltipTrigger><TooltipContent>{t('quote.message')}</TooltipContent></Tooltip>}
      {text && (
        <Tooltip>
          <TooltipTrigger render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="message-copy"
              data-state={state}
              disabled={copying}
              aria-label={state === 'idle' ? t('session.copyMessage') : label}
              onClick={() => void copy()}
            />
          }>
            <HugeiconsIcon icon={state === 'copied' ? Tick02Icon : state === 'failed' ? Alert02Icon : Copy01Icon} size={14} className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
            <span className="sr-only" role="status">{state === 'idle' ? '' : label}</span>
          </TooltipTrigger>
          <TooltipContent>{state === 'failed' ? t('session.copyRetry') : state === 'copied' ? label : t('session.copyMessage')}</TooltipContent>
        </Tooltip>
      )}
      {reply && onFeedback && (
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="message-action" aria-label={t('session.feedbackMessage')} onClick={() => onFeedback()} />}>
            <HugeiconsIcon icon={Comment01Icon} size={14} className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{t('session.feedbackMessage')}</TooltipContent>
        </Tooltip>
      )}
      {message.role === 'user' && onReuse && (
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="message-action" aria-label={t('session.reuseMessage')} onClick={() => onReuse(message)} />}>
            <HugeiconsIcon icon={Edit02Icon} size={14} className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{t('session.reuseMessage')}</TooltipContent>
        </Tooltip>
      )}
      {canFork && source && <ChatForkButton source={source} answer={message.id} />}
    </>
  return (
    <div className={'message-footer' + (reply ? ' message-footer-reply' : '')} data-role={message.role}>
      {reply ? <>
        <div className="message-footer-info">{metadata}</div>
        {(text || onFeedback || canFork) && <div className="message-footer-actions">{actions}</div>}
      </> : <>{metadata}{actions}</>}
    </div>
  )
}
