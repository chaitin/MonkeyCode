import { useEffect, useMemo, useReducer, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, Copy01Icon, Edit02Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import type { ViewMessage } from './store'
import { userMessageBody } from './transcript'
import { formatDuration } from './duration'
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

/**
 * 流式中的页脚：已用时 = runtime 记录的（最后一段内容时间 − 起点）+ 最后一段内容到达后本机经过的时间。
 * 两段各在自己的时钟里算，远程运行时与本机的时钟偏差进不来；中途打开会话时少算的只是连上之前的那一小段。
 * 每秒只重渲染这一行，正文是 memo 过的不跟着重画；回复结束后同一位置换成带用时的页脚。
 */
export function MessageElapsed({ message }: { message: ViewMessage }) {
  const { t } = useTranslation()
  // 最后一段内容在本机到达的时刻：at 变了才重新记
  const seen = useMemo(() => ({ at: message.at, client: Date.now() }), [message.at])
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])
  if (message.startedAt === undefined) return null
  // 正在跑就至少显示 1 秒，不说“不到 1 秒”
  const elapsed = Math.max(1000, Math.max(0, seen.at - message.startedAt) + Math.max(0, Date.now() - seen.client))
  return (
    <div className="message-footer" data-role="assistant" role="status">
      <Spinner className="size-3" />
      <span className="message-duration">{t('session.elapsed', { duration: formatDuration(elapsed, t) })}</span>
    </div>
  )
}

/** 一轮回复只提供一个入口，复制正文原文，保留 Markdown 和代码。用户消息另有“编辑后重新发送”，把原文和附件放回输入框。 */
export function MessageFooter({ message, onReuse }: { message: ViewMessage; onReuse?: (message: ViewMessage) => void }) {
  const { t, i18n } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [copying, setCopying] = useState(false)
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const date = messageDate(message.at)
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
            {date.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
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
