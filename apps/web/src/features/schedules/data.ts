import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { connect, onConnection, onSchedulesChanged, supportsSchedules, supportsPlanAttachments, supportsPlanMediaModels } from '@/services/acp'
import { presetLabelColors } from './label-color'
export interface ScheduleAttachment { name: string; uri: string; preview?: {image?: string; text?: string} }
export interface Spec {
  originSession?: string
  at?: number
  expiresAt?: number
  expert?: string
  resources?: string
  startDate?: string
  endDate?: string
  color?: string
  name: string
  prompt: string
  project: string
  rule: string
  clock: string
  endClock?: string
  zone: string
  newChat: boolean
  model: string
  mediaModels?: { image?: string; video?: string }
  effort: string
  notice: string
  files?: string[]
  attachments?: ScheduleAttachment[]
}
export interface Plan extends Spec {
  id: string
  revision: number
  enabled: boolean
  next: number
}
export interface Run {
  notStarted?: boolean
  missedCount?: number
  removable?: boolean
  color?: string
  id: string
  plan: string
  name: string
  due: number
  started: number
  status: string
  session: string
  anchor?: string
  detail: string
  manual: boolean
}
export function runStatus(r: Pick<Run, 'status'>) {
  switch (r.status) {
    case 'completed': return 'completed'
    case 'unknown': case 'reviewed': case 'queued': case 'waiting': return r.status
    case 'interrupted': return 'runInterrupted'
    case 'running': case 'starting': return 'running'
    case 'missed': case 'cancelled': case 'skipped': return 'notRun'
    default: return 'failed' // 未确认或已人工核查不等于成功。
  }
}
export const historyStatusOptions = ['running', 'waiting', 'completed', 'exception'] as const
export function historyStatusGroup(status: string | null) {
  switch (status) {
    case 'running': case 'waiting': case 'completed': return status
    case 'failed': case 'unknown': case 'reviewed': case 'runInterrupted': case 'exception': return 'exception'
    default: return ''
  }
}
export function useScheduleSupport() {
  return useSyncExternalStore(onConnection, supportsSchedules, supportsPlanAttachments)
}
export async function scheduleRequest<T>(
  name: string,
  params: Record<string, unknown> = {},
) {
  const agent = await connect()
  if (!supportsSchedules()) throw new Error('unsupported')
  if (name === 'save' && (params.spec as Spec | undefined)?.mediaModels && !supportsPlanMediaModels()) throw new Error('schedule_media_unsupported')
  if (name === 'save' && (params.spec as Spec | undefined)?.attachments?.length && !supportsPlanAttachments()) throw new Error('schedule_attachment_unsupported')
  return agent.request<T>('_monkeyai/schedules/' + name, params)
}
export function scheduleWriteError(e: unknown): string {
  switch ((e as { data?: { reason?: string } } | null)?.data?.reason ?? (e instanceof Error ? e.message : '')) {
    case 'schedule_attachment_unsupported': return 'schedule.attachmentUnsupported'
    case 'schedule_media_unsupported': return 'schedule.mediaUnsupported'
    case 'schedule_attachment_unavailable': return 'schedule.schedule_attachment_unavailable'
    case 'schedule_attachment_limit': return 'schedule.attachmentLimit'
    case 'unsupported_thinking_effort': return 'schedule.invalidEffort'
    case 'model_unavailable': return 'schedule.invalidModel'
    case 'schedule_conflict': return 'schedule.conflict'
    case 'schedule_no_future_run': return 'schedule.noFutureHint'
    default: return 'schedule.failedWrite'
  }
}
export function blankPlan(startDate?: string): Plan {
  return {
    id: crypto.randomUUID(),
    color: presetLabelColors[Math.floor(Math.random() * presetLabelColors.length)]!,
    revision: 0,
    ...(startDate ? {startDate} : {}),
    enabled: true,
    next: 0,
    name: '',
    prompt: '',
    project: '',
    rule: 'daily',
    clock: '09:00',
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    newChat: true,
    model: '',
    effort: 'default',
    notice: 'all',
  }
}
export interface PlanSlot { plan: string; due: number; runId?: string }
// Older runtimes may still return receipts and legacy placeholders on the calendar endpoint.
export interface Occurrence extends PlanSlot { runStatus?: string; runDetail?: string; run?: Run; planOnly?: boolean }
export type ScheduleView = { kind: 'cards' }
  | { kind: 'history'; plan?: string }
  | { kind: 'detail'; plan: string; exact: string | null }
  | { kind: 'plan'; plan: string; exact: string | null }
  | { kind: 'week'; start: number; end: number }

export function useScheduleData(view: ScheduleView) {
  const supported = useScheduleSupport()
  const { kind } = view
  const plan = view.kind === 'detail' || view.kind === 'plan' || view.kind === 'history' ? view.plan : undefined
  const exact = view.kind === 'detail' || view.kind === 'plan' ? view.exact : undefined
  const start = view.kind === 'week' ? view.start : undefined, end = view.kind === 'week' ? view.end : undefined
  const key = JSON.stringify([kind,plan,exact,start,end])
  const [snapshot, setData] = useState<{ key: string; plans: Plan[]; runs: Run[]; events: Occurrence[] } | null>(null),
    [error, setError] = useState(false)
  const reload = useRef<(() => Promise<void>) | null>(null)
  const refresh = useCallback(async () => { await reload.current?.() }, [])
  useEffect(() => {
    setData(null)
    setError(false)
    if (!supported) return
    let seq = 0, pending = false
    async function load(force = false) {
      // 轮询和获焦不抢占慢请求；写入后的刷新必须读到写入之后的结果。
      if (pending && !force) return
      const id = ++seq
      pending = true
      try {
        const [plans, runs, events] = await Promise.all([
          kind === 'history' && !plan ? [] : scheduleRequest<Plan[]>('list'),
          kind === 'detail' || kind === 'plan' || kind === 'history' ? scheduleRequest<Run[]>('runs', { ...(plan ? {id:plan} : {}), ...(exact ? {run:exact} : {}), ...(kind !== 'plan' ? {historyOnly:true} : {}) }) : [],
          kind === 'week' ? scheduleRequest<Occurrence[]>('calendar',{start,end}) : [],
        ])
        if (id === seq) {
          setData({ key, plans, runs, events })
          setError(false)
        }
      } catch {
        if (id === seq) setError(true)
      } finally {
        if (id === seq) pending = false
      }
    }
    reload.current = () => load(true)
    const unsubscribe = onSchedulesChanged(()=>{void load(true)})
    const onFocus = () => { void load() }
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load()
    }, 4000)
    window.addEventListener('focus', onFocus)
    return () => {
      seq++
      reload.current = null
      unsubscribe()
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [kind, plan, exact, start, end, key, supported])
  return { supported, data: snapshot?.key === key ? snapshot : null, error, refresh }
}

// 卡片和详情共用：只差一天时给相对日期，再远就退回完整日期。
export function nextRunText(next: number, lang: string, zone: string) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone || undefined, dateStyle: 'short' })
  // 按计划时区比较日期，不用经过夏令时的小时差。
  const days = (Date.parse(day.format(next)) - Date.parse(day.format(Date.now()))) / 86_400_000
  if (days !== 0 && days !== 1) return dateText(next, lang, zone || undefined)
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(days, 'day')
  return relative + ' ' + new Date(next).toLocaleTimeString(lang, { timeZone: zone || undefined, hour: '2-digit', minute: '2-digit', hour12: false })
}

export function dateText(n: number, lang: string, zone?: string) {
  return new Date(n).toLocaleString(lang, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: zone,
  })
}
export function runLink(r: Pick<Run, 'plan' | 'id' | 'session'>) {
  const query = new URLSearchParams({ schedule: r.plan, run: r.id })
  return r.session
    ? '/sessions/' + encodeURIComponent(r.session) + '?' + query
    : '/schedules/' + encodeURIComponent(r.plan) + '?' + query
}

export function runDetailLink(r: Pick<Run, 'plan' | 'id'>) {
  return '/schedules/' + encodeURIComponent(r.plan) + '?run=' + encodeURIComponent(r.id)
}
