/**
 * [INPUT]: 依赖消息时间、会话活动与翻译资源。
 * [OUTPUT]: 展示消息元信息、实际操作与等待反馈；区分工具完成、回复分段和整轮结束。
 * [POS]: 会话消息页脚与唯一运行活动行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useReducer, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, Copy01Icon, Edit02Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import type { ViewMessage } from './store'
import { userMessageBody } from './transcript'
import { formatDuration } from './duration'
import type { ReplyActivity } from './reply-activity'
import './message-metadata.css'

function messageDate(at: number | undefined): Date | null {
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? null : date
}

export function messageDay(at: number | undefined): string | undefined {
  const date = messageDate(at)
  return date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : undefined
}

export function MessageDateSeparator({ at }: { at: number }) {
  const { t, i18n } = useTranslation()
  const date = messageDate(at)
  if (!date) return null
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const day = messageDay(at)
  const label = day === messageDay(now.getTime())
    ? t('nav.today')
    : day === messageDay(yesterday.getTime())
      ? t('nav.yesterday')
      : date.toLocaleDateString(i18n.language, { year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' })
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
/** 等到这么久再补一句可以停 */
export const NUDGE_MS = 120_000

/**
 * 运行中的回复末尾：活动行。依次亮起的四点阵 + 跟着阶段走的动词 + 整轮用时 + 已输出字数。
 * 字数在涨就说明模型在出内容；停了就是在等，超过 STALL_MS 改说"等待模型响应"并给出多久没有新内容，超过 NUDGE_MS 补一句可以停。
 * 整轮用时 = runtime 记录的（最后一段内容时间 − 起点）+ 最后一段内容到达后本机经过的时间：两段各在自己的时钟里算，
 * 远程运行时与本机的时钟偏差进不来。"多久没有新内容"另外从工具跑完、用户回应完重新起算，长命令跑完不会立刻被说成卡住。
 * 在等用户授权或回答时没有东西在跑：四点阵停下、动词不扫光，只静态说明在等谁。
 * 每秒只重渲染这一行，正文是 memo 过的不跟着重画；回复结束后同一位置换成带用时的页脚。
 */
export function MessageActivity({ message, activity, attention }: {
  message?: ViewMessage
  activity: ReplyActivity
  /** 在等用户授权或回答：说清楚在等谁，不算在等模型 */
  attention?: 'awaitingApproval' | 'awaitingInput'
}) {
  const { t, i18n } = useTranslation()
  // 最后一段内容在本机到达的时刻：at 变了才重新记
  const at = message?.at
  const seen = useMemo(() => ({ at, client: Date.now() }), [at])
  // 安静从什么时候算起：新内容、工具跑完、用户回应完都重新算
  const quietSince = useMemo(() => Date.now(), [at, activity.busy, attention])
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])
  const now = Date.now()
  const quiet = Math.max(0, now - quietSince)
  const stalled = !attention && !activity.busy && quiet >= STALL_MS
  const { phase, operation } = activity
  const operationText = operation && (operation.text || [t('tools.actions.' + operation.action), operation.target].filter(Boolean).join(' '))
  const operationKey = operation?.status === 'failed' ? 'failedOperation'
    : operation?.status === 'completed' ? 'recentOperation' : 'currentOperation'
  const verb = attention ? t('composer.activity.' + attention)
    : stalled ? t('session.activity.waiting')
    : phase.kind === 'tool' ? t('session.activity.tool', { action: t('tools.actions.' + phase.action) })
    : t('session.activity.' + phase.kind)
  // 正在跑就至少显示 1 秒，不说“不到 1 秒”
  const elapsed = message?.startedAt === undefined || seen.at === undefined ? undefined : Math.max(1000, Math.max(0, seen.at - message.startedAt) + Math.max(0, now - seen.client))
  return (
    <>
      <div className="message-footer message-activity" data-role="assistant" data-stalled={stalled || undefined} data-paused={attention ? '' : undefined} role="status">
        <span className="activity-glyph" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className={'message-activity-verb' + (attention ? '' : ' activity-shine')}>{verb}</span>
        {elapsed !== undefined && <span className="message-activity-time">{formatDuration(elapsed, t)}</span>}
        {stalled ? <span className="message-activity-detail">{t('session.activity.quiet', { duration: formatDuration(quiet, t) })}</span>
          : activity.chars > 0 && <span className="message-activity-detail">{t('session.activity.output', { count: activity.chars, formatted: activity.chars.toLocaleString(i18n.language) })}</span>}
      </div>
      {operationText && !attention && <p className="message-activity-operation" role="status">{t('session.activity.' + operationKey, { operation: operationText })}</p>}
      {stalled && quiet >= NUDGE_MS && <p className="message-activity-nudge">{t('session.activity.nudge')}</p>}
    </>
  )
}

/** 一轮回复只提供一个入口，复制正文原文，保留 Markdown 和代码。用户消息另有“编辑后重新发送”，把原文和附件放回输入框。 */
const clock = (date: Date, language: string) => date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function MessageFooter({ message, continued = false, onReuse }: { message: ViewMessage; continued?: boolean; onReuse?: (message: ViewMessage) => void }) {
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
  const duration = replyDuration(message)
  const steer = message.origin?.type === 'steer' ? message.origin : undefined
  const text = message.parts.flatMap(part => part.type === 'text' ? [userMessageBody(part.text).trim()] : []).filter(Boolean).join('\n\n')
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
  return (
    <div className="message-footer" data-role={message.role}>
      {steer && <span className="message-steer" role="status" title={t(`session.steer.${steer.state}Hint`)}>
        {t(`session.steer.${steer.state}`)}
      </span>}
      {date && (
        <Tooltip>
          <TooltipTrigger render={<time dateTime={date.toISOString()} aria-label={fullTime} tabIndex={0} className="message-time rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>
            {reply && message.endedAt !== undefined ? t(continued ? 'session.segmentEndedAt' : 'session.endedAt', { time: clock(date, i18n.language) }) : clock(date, i18n.language)}
          </TooltipTrigger>
          <TooltipContent side="bottom" align={message.role === 'user' ? 'end' : 'start'} className="whitespace-nowrap">
            {fullTime}
          </TooltipContent>
        </Tooltip>
      )}
      {duration !== undefined && <span className="message-duration">{t('session.duration.label', { duration: formatDuration(duration, t) })}</span>}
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
      {message.role === 'user' && onReuse && (
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="message-action" aria-label={t('session.reuseMessage')} onClick={() => onReuse(message)} />}>
            <HugeiconsIcon icon={Edit02Icon} size={14} className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{t('session.reuseMessage')}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
