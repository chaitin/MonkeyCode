/**
 * [INPUT]: 依赖 React Router 的位置与查询参数、定时任务数据及运行时通知。
 * [OUTPUT]: 导出 SchedulesPage、按运行记录定位消息的 ScheduleRunMenu 和 ScheduleNotifications。
 * [POS]: 本机与远程工作台共用任务页。记录按所选计划或操作端时区显示，人工核查沿用所选轮次。编辑和删除显示执行设备，入职模板读取该设备提供的文件名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { matchPath, parsePath, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import {
  Clock01Icon,
  Add01Icon,
  PlayIcon,
  Copy01Icon,
  Delete02Icon,
  Edit02Icon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import {
  DropdownMenuItem,
} from '@monkeyai/ui/components/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@monkeyai/ui/components/dialog'
import { ScheduleEditor } from './ScheduleEditor'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { onboardingSampleFiles, supportsOnboardingSamples } from '@/services/acp'
import { onboardingAttachments } from '@/features/schedules/onboarding'
import { ScheduleRunPicker } from './ScheduleRunPicker'
import { wallTimeText } from '@/features/schedules/time-text'
import { ruleText } from '@/features/schedules/rule-text'
import { ScheduleDetail } from './ScheduleDetail'
import { ScheduleChevron } from './ScheduleChevron'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { ScheduleActionsMenu, useRunActions } from './ScheduleRunActions'
import { runStatus, runStatusKey, historyStatusOptions, historyStatusGroup } from '@/features/schedules/run-status'
import {
  blankPlan,
  useScheduleData,
  scheduleRequest,
  scheduleWriteError,
  dateText,
  nextRunText,
  runLink,
  type Plan,
  type Run,
} from '@/features/schedules/data'
import { onScheduleFinished, onScheduleSessionReady, onSchedulesChanged, supportsScheduleCalendar, supportsPlanFields, supportsCustomPlanColors, supportsPlanAttachments, supportsIntervalPlans, supportsPlanMediaModels } from '@/services/acp'
import { SchedulePlanCard } from './SchedulePlanCard'
import { DateMenu, WeekBoard, dateKey, fromDateKey, localDay, weekStart } from './ScheduleWeek'
import { useSessions } from '@/features/sessions/store'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { clientSessionReads } from '@/services/acp/session-reads'
import { SessionRemindersPage } from './SessionRemindersPage'
import './schedules.css'

function listSearchFromState(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from
  if (typeof from !== 'string') return ''
  const { pathname = '', search = '' } = parsePath(from)
  return matchPath('/schedules', pathname) ? search : ''
}

// 写请求可能已入库但回执丢失。同一窗口刷新或重连后仍用原编号核对。
const pendingReceipts = new Map<string,string>()
function storedReceipt(key:string) {
  try { return pendingReceipts.get(key) ?? window.sessionStorage.getItem(key) }
  catch { return pendingReceipts.get(key) }
}
function rememberReceipt(key:string, id:string) {
  pendingReceipts.set(key,id)
  try { window.sessionStorage.setItem(key,id) } catch { /* 窗口内仍可恢复 */ }
}
function forgetReceipt(key:string, id:string) {
  if (storedReceipt(key) !== id) return
  pendingReceipts.delete(key)
  try { window.sessionStorage.removeItem(key) } catch { /* 存储不可用 */ }
}

export function ScheduleNotifications() {
  const { t } = useTranslation(),
    navigate = useNavigate()
  useEffect(() => onSchedulesChanged(changed => {
    if (changed) void useSessions.getState().refresh(true).catch(() => {})
  }), [])
  useEffect(
    () =>
      onScheduleFinished((n) => {
        const status = runStatus(n)
        if (!status && n.status !== 'unknown') return
        // 会话可以正常结束，但自动跟进没有安排下一期，通知必须说清这件事。
        const followupStopped = n.status === 'failed' && n.detail === 'adaptive_decision_missing'
        const success = status === 'idle' && !followupStopped
        const attention = status === 'error' || followupStopped
        const title = followupStopped ? t('schedule.adaptive_decision_missing')
          : status ? t(runStatusKey(status)) : t('schedule.runStatusUnavailable', {action:t('schedule.run')})
        const scope = n.session && useSessions.getState().notificationScope
        if (scope && n.session) {
          void host.showSessionNotification?.({...scope, id:n.id, sessionId:n.session, kind:success ? 'success' : 'error', title, body:n.name}).catch(() => {})
        }
        const show = success ? toast.success : attention ? toast.error : toast
        show(
          title,
          {
            className: 'session-toast',
            description: attention ? <span className="session-toast-session" title={n.name}>{n.name}</span> : n.name,
            duration: attention ? 8000 : 4000,
            closeButton: true,
            action: n.session && scope ? {
              label: t('schedule.open'),
              onClick: () => {
                const account = useAuth.getState().account
                if (account?.id === scope.accountId && account.server.url === scope.serverUrl) {
                  void navigate('/sessions/' + encodeURIComponent(n.session!))
                }
              },
            } : undefined,
          },
        )
      }),
    [t, navigate],
  )
  return null
}
function HistoryTaskName({ name, option, label }: { name: string; option?: string; label: string }) {
  const text = useRef<HTMLSpanElement>(null)
  const [show, setShow] = useState(false)
  const caption = <span ref={text} className="block min-w-0 truncate">{name}</span>
  return <Tooltip open={show} onOpenChange={open => {
    const el = text.current
    setShow(Boolean(open && el && el.scrollWidth > el.clientWidth))
  }}>
    {/* 提示与下拉控件共用一个元素，保留下拉控件的主题标记。 */}
    {option === undefined ? <TooltipTrigger data-slot="select-trigger" render={<SelectTrigger size="sm" className="history-select" data-filter="plan" aria-label={label} indicator={<ScheduleChevron/>}/> }>
      <SelectValue>{caption}</SelectValue>
    </TooltipTrigger> : <TooltipTrigger data-slot="select-item" render={<SelectItem value={option} className="history-task-option"/>}>{caption}</TooltipTrigger>}
    <TooltipContent side={option === undefined ? 'top' : 'right'} className="whitespace-normal break-words">{name}</TooltipContent>
  </Tooltip>
}

function RecordList({
  runs,
  zone,
  open,
  onRemove,
  onReview,
  refresh,
}: {
  runs: Run[]
  zone?: string
  open: (r: Run) => void
  onRemove: (r: Run) => void
  onReview: (r: Run) => void
  refresh: () => Promise<void>
}) {
  const { t, i18n } = useTranslation()
  const [reading, setReading] = useState(false)
  async function retryRead() {
    if (reading) return
    setReading(true)
    try { await refresh() } finally { setReading(false) }
  }
  return (
    <div className="schedule-records">
      {runs.map((r) => {
        const status = runStatus(r)
        const time = dateText(r.due, i18n.language, zone, 'short')
        const subject = '\u2068' + r.name + '\u2069 · ' + time
        const badge = status && <b data-status={status}>{t(runStatusKey(status))}</b>
        const canReview = r.status === 'unknown' && !status
        return (
        <div className="schedule-record-row" key={r.id}>
        <button
          className="schedule-record"
          onClick={() => open(r)}
        >
          <span>
            <strong dir="auto">{r.name}</strong>
            <small>
              <time dateTime={new Date(r.due).toISOString()}>{time}</time> ·{' '}
              {t('schedule.' + (r.manual ? 'manual' : 'scheduled'))}
              {r.status === 'failed' && r.detail && ' · ' + t(['schedule.' + r.detail, 'errors.codes.' + r.detail, 'schedule.engine_reported_failure'])}
            </small>
          </span>
          {badge}
        </button>
        {r.removable && <button
          type="button"
          className="schedule-more"
          title={t('schedule.removeRun')}
          aria-label={t('schedule.removeRun') + ' · ' + subject}
          onClick={() => onRemove(r)}
        ><HugeiconsIcon icon={Delete02Icon} size={16} aria-hidden="true"/></button>}
        {(r.sessionStatusUnavailable || canReview) && <div className="schedule-record-recovery">
          {r.sessionStatusUnavailable && <>
            <small>{t('schedule.unreadableTurn')}</small>
            <button type="button" className="schedule-create" disabled={reading} aria-label={t('schedule.refresh') + ' · ' + subject} onClick={() => void retryRead()}>{t('schedule.refresh')}</button>
          </>}
          {canReview && <button type="button" className="schedule-create" aria-label={t('schedule.reviewRun') + ' · ' + subject} onClick={() => onReview(r)}>{t('schedule.reviewRun')}</button>}
        </div>}
        </div>
        )
      })}
    </div>
  )
}
export function ScheduleRunMenu({ plan, selected }: { plan: string; selected: string | null }) {
  const navigate = useNavigate(), location = useLocation()
  const back = '/schedules' + listSearchFromState(location.state)
  const openRun = useOpenRun(back)
  const { data, error, refresh } = useScheduleData({kind:'detail', plan, exact:selected})
  const { id = '' } = useParams()
  const ready = useSessions(s => s.ready && !!s.views[id] && !s.views[id]?.initializing && !s.views[id]?.loading)
  const reveal = useSessions(s => s.revealMessage)
  const explicitRun = new URLSearchParams(location.search).get('run')
  const run = data?.runs.find(r => r.id === explicitRun && r.session === id)
  const handled = useRef<string | null>(null)
  const {t} = useTranslation()
  useEffect(() => {
    if (!ready || !run || handled.current === location.key) return
    handled.current = location.key
    if (run.anchor) reveal(id, run.anchor, null, {byId:true})
    else toast(t('schedule.noRunMessage'), run.detail ? {description:t(['schedule.' + run.detail, 'errors.codes.' + run.detail, 'schedule.engine_reported_failure'])} : undefined)
  }, [ready, run, location.key, id, reveal, t])
  const current = data?.plans.find(p => p.id === plan)
  return <ScheduleRunPicker runs={data?.runs} selected={selected} zone={current?.zone} error={error} onRetry={refresh}
      onSelect={openRun}
      onDetails={() => navigate('/schedules/' + encodeURIComponent(plan), {state:{from:back}})} />
}

function ScheduleTabs({ search, inDetail }: { search: string; inDetail: boolean }) {
  const { t } = useTranslation(), navigate = useNavigate()
  const params = new URLSearchParams(search), history = params.get('tab') === 'runs'
  function openList(runs: boolean) {
    if (!inDetail && runs === history) return
    const next = new URLSearchParams(params)
    if (runs) next.set('tab', 'runs')
    else next.delete('tab')
    void navigate({ pathname: '/schedules', search: next.toString() })
  }
  return <SlidingTrack className="schedule-tabs" indicatorClassName="schedule-tab-indicator">
    {(['taskList', 'history'] as const).map(key => <button key={key} type="button"
      aria-pressed={history === (key === 'history')} onClick={() => openList(key === 'history')}>
      {t('schedule.' + key)}
    </button>)}
  </SlidingTrack>
}

function useOpenRun(back: string) {
  const navigate = useNavigate(), {t} = useTranslation()
  return (r: Run) => {
    if (r.session) {
      void navigate(runLink(r), {state:{from:back}})
      return
    }
    toast(t('schedule.noSession'), r.detail ? {description:t('schedule.' + r.detail, {defaultValue:t('schedule.noSession')})} : undefined)
  }
}
function planStatus(p: Plan) {
  return p.enabled ? 'active' : 'paused'
}

const layoutKey = 'monkeyai.schedules.layout'
const recommendations = [
  { key: 'brief', rule: 'daily', clock: '08:00' },
  { key: 'onboarding', rule: 'weekdays', clock: '07:00' },
  { key: 'weeklyReport', rule: '5', clock: '17:00' },
] as const
function readLayout(): 'cards' | 'week' {
  try { return window.localStorage.getItem(layoutKey) === 'week' ? 'week' : 'cards' }
  catch { return 'cards' }
}

// 通知可跨越语言切换。保留消息键，等通知实际显示时再取窗口词表。
function RunNotice({ message, fallback }: { message: string; fallback?: string }) {
  const { t } = useTranslation()
  return t(fallback ? ['schedule.' + message, 'schedule.' + fallback] : 'schedule.' + message, { action: t('schedule.run') })
}

export function SchedulesPage({ chatDetail }: { chatDetail?: {id: string; close: () => void} } = {}) {
  const { open: sidebarOpen, isMobile } = useSidebar()
  const { t, i18n } = useTranslation(),
    navigate = useNavigate(),
    { planId: routePlanId } = useParams(),
    [q, setQ] = useSearchParams(), location=useLocation()
  const [preferredLayout, setPreferredLayout] = useState(readLayout)
  const planId = chatDetail?.id ?? routePlanId
  const target = windowTarget()
  const deviceName = target?.transport === 'relay' ? target.name?.trim() || target.machineId : t('nav.thisMachine')
  // 带日期的旧周历链接仍定位到当天，不改写用户偏好。
  const layout = q.get('layout') ?? (q.has('day') ? 'week' : preferredLayout)
  const history=q.get('tab')==='runs', runPlan=history ? q.get('plan') : null, calendarAvailable=supportsScheduleCalendar(), weekMode=!planId&&!history&&layout==='week'&&calendarAvailable,
    day=fromDateKey(q.get('day')), start=weekStart(day),
    { data, error, supported, refresh } = useScheduleData(planId ? {kind:'plan',plan:planId,exact:q.get('run')}
      : weekMode ? {kind:'week',start:+start,end:+localDay(start,7)} : history ? {kind:'history',plan:runPlan ?? undefined} : {kind:'cards'})
  const [search,setSearch]=useState('');const changeQuery=(values:Record<string,string>)=>setQ(prev=>{const n=new URLSearchParams(prev);for(const [k,v] of Object.entries(values)){if(v)n.set(k,v);else n.delete(k)}return n},{replace:true})
  const [createdId, setCreatedId] = useState('')
  function switchLayout() {
    const next = weekMode ? 'cards' : 'week'
    setPreferredLayout(next)
    try { window.localStorage.setItem(layoutKey, next) } catch { /* 本地存储不可用时仍允许切换。 */ }
    changeQuery({layout: next})
  }
  const [focusSlot, setFocusSlot] = useState<{id: string; due: number} | null>(null)
  useEffect(() => {
    if (!createdId) return
    const created = data?.plans.find(p => p.id === createdId)
    if (!created) return
    setCreatedId('')
    const due = created.next
    if (!created.enabled || due <= 0) return
    toast(t('schedule.createdNext', {time: dateText(due, i18n.language, created.zone)}))
    if (!weekMode) return
    setFocusSlot({id: created.id, due})
    setQ(prev => {
      const next = new URLSearchParams(prev)
      next.set('day', dateKey(new Date(due)))
      return next
    }, {replace: true})
  }, [weekMode, createdId, data, setQ, t, i18n.language])
  const listSearch = planId ? listSearchFromState(location.state) : location.search
  const back = '/schedules' + listSearch
  const historyZone = data?.plans.find(p => p.id === runPlan)?.zone || undefined
  // 删掉当前弹窗正在展示的那条记录时，只清运行编号，弹窗留在原计划。
  const runActions = useRunActions(refresh, r => {if (planId && r.id === q.get('run')) {
    setQ(prev=>{const next=new URLSearchParams(prev);next.delete('run');return next},{replace:true,state:location.state})
  }}, historyZone)
  const [editor, setEditor] = useState<{plan: Plan; copyFrom?: Pick<Plan, 'id' | 'revision'>} | null>(null)
  const editing = editor?.plan
  const edit = (p: Plan | null) => setEditor(p && {plan:p})
  const [filter, setFilter] = useState('all'),
    [confirm, setConfirm] = useState<{
      id: string
      revision: number
      name: string
    } | null>(null),
    [busy, setBusy] = useState(false),
    lock = useRef(false)
  const ready = useSessions((s) => s.ready)
  const runs = data?.runs ?? [],
    plans = data?.plans ?? [],
    plan = plans.find((p) => p.id === planId),
    latest=runs.reduce<Run|undefined>((a,b)=>!a||a.due<b.due?b:a,undefined),
    selected=q.has('run') ? runs.find(r=>r.id===q.get('run')) : undefined
  const scope = useSessions((s) => s.notificationScope)
  const pendingRun = useRef<{plan:string; stop:() => void} | null>(null)
  useEffect(() => () => { pendingRun.current?.stop() }, [location.key, scope?.accountId, scope?.serverUrl])
  const openRun = useOpenRun(back)
  const openPlan = (p: Plan) => {
    void navigate('/schedules/'+encodeURIComponent(p.id),{state:{from:back}})
  }
  const openRecords = (p: Plan) => {
    void navigate('/schedules?tab=runs&plan=' + encodeURIComponent(p.id))
  }
  const duplicate = (p: Plan) => {
    setEditor({plan: { ...p, id: crypto.randomUUID(), revision: 0, enabled: false, next: 0, name: p.name + ' · ' + t('schedule.duplicatePlan') }, copyFrom: {id:p.id, revision:p.revision}})
  }
  async function act(name: string, params: Record<string, unknown>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await scheduleRequest(name, params)
      setConfirm(null)
      if (name === 'remove' && planId) {
        if (chatDetail) chatDetail.close()
        else await navigate(back, {replace:true})
      }
      await refresh()
    } catch (e) {
      toast.error(t(scheduleWriteError(e)))
      await refresh()
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  async function runNow(p: Plan) {
    if (pendingRun.current?.plan === p.id) return
    pendingRun.current?.stop()
    // 保留本机旧回执键；远程回执绑定执行设备。
    const key = 'schedule.receipt.' + JSON.stringify([scope?.serverUrl, scope?.accountId, ...(target?.transport === 'relay' ? [target.serverId, target.machineId] : []), p.id])
    const previous = storedReceipt(key)
    const requestId = previous || crypto.randomUUID()
    rememberReceipt(key,requestId)
    let confirmed = false
    let phase: 'submitting' | 'queued' | 'starting' = 'submitting'
    const hint = toast.loading(<RunNotice message={previous ? 'checkingReceipt' : 'submitting'}/>, {description:p.name})
    // 就绪事件可能早于提交回执；先订阅，再发起请求。
    const unsubscribe = onScheduleSessionReady(n => {
      if (!active() || n.id !== requestId || n.plan !== p.id || !n.session) return
      forgetReceipt(key,requestId)
      stop()
      void navigate(runLink(n), {state:{from:back}})
    })
    function stop() {
      pendingRun.current = null
      unsubscribe()
      toast.dismiss(hint)
    }
    const active = () => pendingRun.current?.stop === stop
    pendingRun.current = {plan:p.id, stop}
    try {
      let recovered: Run | undefined
      if (previous) {
        const rows = await scheduleRequest<Run[]>('runs', {id:p.id, run:requestId})
        if (!active()) return
        recovered = rows.find(r => r.id === requestId && r.plan === p.id)
      }
      const receipt = recovered ?? await scheduleRequest<Run>('run', {id:p.id, requestId})
      if (receipt?.id !== requestId || receipt.plan !== p.id) throw new Error('unconfirmed_receipt')
      confirmed = true
      if (!active()) return
      let run = receipt, delay = 500
      while (active() && run?.id && run.plan === p.id) {
        if (run.session) { forgetReceipt(key,requestId); openRun(run); return }
        if (!['queued','starting','running'].includes(run.status)) {
          forgetReceipt(key,requestId)
          toast(<RunNotice message={run.detail || 'noSession'} fallback="noSession"/>)
          break
        }
        const nextPhase = run.status === 'queued' ? 'queued' : 'starting'
        if (phase !== nextPhase) {
          phase = nextPhase
          toast.loading(<RunNotice message={phase}/>, {id:hint, description:p.name})
        }
        await new Promise(resolve => window.setTimeout(resolve, delay))
        if (!active()) return
        delay = Math.min(delay * 2, 4000)
        const rows = await scheduleRequest<Run[]>('runs', {id:p.id, run:receipt.id})
        if (!active()) return
        const match = rows.find(r => r.id === receipt.id && r.plan === p.id)
        if (!match) { forgetReceipt(key,requestId); toast(<RunNotice message="runConfirmed"/>); break }
        run = match
      }
    } catch (error) {
      if (active() && scheduleWriteError(error) === 'schedule.reviewRequired') {
        forgetReceipt(key,requestId)
        toast(<RunNotice message="reviewRequired"/>)
        openRecords(p)
      } else if (active()) toast(<RunNotice message={confirmed ? 'runStatusUnavailable' : 'runUnconfirmed'}/>)
    } finally {
      if (active()) stop()
    }
  }
  const toggle = (p: Plan) => p.enabled && p.next <= 0 ? null : (
    <input
      type="checkbox"
      role="switch"
      className="schedule-switch"
      checked={p.enabled}
      disabled={busy}
      aria-label={t('schedule.enabled') + ' · ' + p.name}
      onChange={() =>
        void act('save', {
          id: p.id,
          revision: p.revision,
          spec: p,
          enabled: !p.enabled,
        })
      }
    />
  )
  const menu = (p: Plan) => (
    <ScheduleActionsMenu name={p.name}>
        <DropdownMenuItem onClick={() => openRecords(p)}>
          <HugeiconsIcon icon={Clock01Icon} size={15} aria-hidden="true"/>{t('schedule.taskRecords')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => edit(p)}>
          <HugeiconsIcon icon={Edit02Icon} size={15} aria-hidden="true"/>{t('schedule.edit')}
        </DropdownMenuItem>
        {!planId && p.rule!=='adaptive' && <DropdownMenuItem onClick={() => runNow(p)}>
          <HugeiconsIcon icon={PlayIcon} size={15} aria-hidden="true"/>{t('schedule.run')}
        </DropdownMenuItem>}
        {!p.originSession && <DropdownMenuItem onClick={() => duplicate(p)}>
          <HugeiconsIcon icon={Copy01Icon} size={15} aria-hidden="true"/>{t('schedule.duplicatePlan')}
        </DropdownMenuItem>}
        <DropdownMenuItem
          className="schedule-menu-danger"
          onClick={() =>
            setConfirm({ id: p.id, revision: p.revision, name: p.name })
          }
        >
          <HugeiconsIcon icon={Delete02Icon} size={15} aria-hidden="true"/>{t('schedule.remove')}
        </DropdownMenuItem>
    </ScheduleActionsMenu>
  )
  const matchingPlans=plans.filter(p=>(filter==='all'||filter===planStatus(p))&&(p.name+' '+p.prompt).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const statusOptions = historyStatusOptions
  const status = historyStatusGroup(q.get('status'))
  const runQuery = q.get('keyword') ?? '', trigger = q.get('trigger') ?? ''
  const needle = runQuery.trim().toLocaleLowerCase()
  const filtered = Boolean(runPlan || status || trigger || needle)
  const visibleRuns = history ? runs.filter(r => (!status || historyStatusGroup(runStatus(r)) === status)
    && (!trigger || (r.manual ? 'manual' : 'scheduled') === trigger)
    && r.name.toLocaleLowerCase().includes(needle)) : []
  const taskNames = new Map<string,string>()
  if (history) {
    for (const r of runs) if (!taskNames.has(r.plan)) taskNames.set(r.plan, r.name)
    for (const p of plans) taskNames.set(p.id, p.name)
    if (runPlan && !taskNames.has(runPlan)) taskNames.set(runPlan, t('schedule.missingPlan'))
  }
  const count = (f: string) =>
    plans.filter((p) => f === 'all' || f === planStatus(p)).length
  const sidebarToggle = (isMobile || !sidebarOpen) && (
    <SidebarTrigger className="schedule-sidebar-toggle" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />
  )
  const detail = (
        <ScheduleDetail
          plan={plan}
          name={selected?.name}
          status={plan && planStatus(plan)}
          repeat={plan?.rule ? ruleText(plan.rule, i18n.language, t) : undefined}
          toggle={plan && (toggle(plan) ?? (
            <button type="button" className="schedule-adjust-validity" disabled={busy} onClick={() => edit(plan)}>
              {t('schedule.adjustValidity')}
            </button>
          ))}
          lastRun={latest}
          onClose={chatDetail?.close ?? (() => navigate(back, {replace:true}))}
          controls={plan && <>
            <button type="button" className="schedule-create schedule-primary" onClick={() => runNow(plan)}>
              <HugeiconsIcon icon={PlayIcon} size={15} aria-hidden="true"/>{t('schedule.run')}
            </button>
            {menu(plan)}
          </>}
        />
  )
  const relatedDialogs = <>
      {editing && (
        <ScheduleEditor
          deviceName={deviceName}
          mediaModelsEnabled={supportsPlanMediaModels()}
          intervals={supportsIntervalPlans()} fields={supportsPlanFields()} customColors={supportsCustomPlanColors()} attachmentsEnabled={supportsPlanAttachments() && windowTarget()?.transport !== 'relay'} key={editing.id}
          plan={editing} copyFrom={editor.copyFrom}
          close={() => edit(null)}
          saved={() => {
            if (editing.revision === 0) {
              setSearch('')
              setCreatedId(editing.id)
              if (history) changeQuery({tab:''})
            }
            edit(null)
            setFilter('all')
            void refresh()
            if (editing.revision > 0) toast(t('schedule.saved'))
          }}
        />
      )}
      {runActions.dialog}
      {confirm && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) setConfirm(null)
          }}
        >
          <DialogContent className="schedule-confirm-dialog" closeLabel={t('common.close')}>
            <DialogTitle>{t('schedule.remove')}</DialogTitle>
            <DialogDescription>
              <span className="block break-words">{t('settings.devices.executionDevice')} · <bdi>{deviceName}</bdi></span>
              {t('schedule.confirmDelete', {name: '\u2068' + confirm.name + '\u2069'})}
            </DialogDescription>
            <div className="schedule-confirm">
              <button disabled={busy} onClick={() => setConfirm(null)}>
                {t('schedule.cancel')}
              </button>
              <button
                disabled={busy}
                onClick={() => void act('remove', {id:confirm.id, revision:confirm.revision})}
              >{t('schedule.remove')}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
  </>
  if (chatDetail) return <>{supported && data && !error ? detail : <Dialog open onOpenChange={open => { if (!open) chatDetail.close() }}><DialogContent closeLabel={t('common.close')} aria-describedby={undefined}>
    <DialogTitle>{t('schedule.planDetail')}</DialogTitle><p role="status">{t(!supported && ready ? 'schedule.unsupported' : error ? 'schedule.failedRead' : 'schedule.loading')}</p>
    {error && <button onClick={() => void refresh()}>{t('schedule.refresh')}</button>}
  </DialogContent></Dialog>}{relatedDialogs}</>
  return (
    <main className={'schedule-page'+(weekMode?' sw-page':'')} data-schedule-list={!planId && !weekMode || undefined}>
      <header className="schedule-header">
        {sidebarToggle}
        <ScheduleTabs search={listSearch} inDetail={Boolean(planId)} />
        {supported && !planId && history && (
          <button className="schedule-create" onClick={() => edit(blankPlan())}>
            <HugeiconsIcon icon={Add01Icon} size={16} />
            {t('schedule.new')}
          </button>
        )}
      </header>
      {supported&&!planId&&!history&&<div className="sw-tools" data-cards={!weekMode || undefined}>
        <div className="sw-view-controls">
        {calendarAvailable&&<button className="sw-layout" aria-label={t(weekMode?'schedule.cardsView':'schedule.weekView')} title={t(weekMode?'schedule.cardsView':'schedule.weekView')} onClick={switchLayout}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{weekMode?<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>:<path d="M3 5h18v16H3zM3 10h18M7 3v4m10-4v4"/>}</svg></button>}
        {weekMode&&<DateMenu day={day} choose={d=>changeQuery({day:dateKey(d)})}/>}
        {!weekMode && data && !error && <div className="schedule-filters">
          {['all', 'active', 'paused'].map(f => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t('schedule.' + f)} ({count(f)})
            </button>
          ))}
        </div>}
        </div>
        <div className="sw-tool-actions">
          <label className="schedule-search-field"><HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true"/><input type="search" aria-label={t('schedule.searchPlans')} placeholder={t('schedule.searchPlans')} value={search} onChange={e=>setSearch(e.target.value)}/></label>
          <button className="schedule-create schedule-primary" onClick={()=>edit(blankPlan(dateKey(day)))}><HugeiconsIcon icon={Add01Icon} size={15}/>{t('schedule.newShort')}</button>
        </div>
      </div>}
      {!supported ? (
        <p className="schedule-empty">
          {t(ready ? 'schedule.unsupported' : 'schedule.loading')}
        </p>
      ) : error ? (
        <div role="alert" className="schedule-empty">
          {t('schedule.failedRead')}{' '}
          <button onClick={() => void refresh()}>
            {t('schedule.refresh')}
          </button>
        </div>
      ) : !data ? (
        <p className="schedule-empty">{t('schedule.loading')}</p>
      ) : planId ? (
        detail
      ) : !history && !plans.length ? (
        <>
        <p className="schedule-empty schedule-empty-plans">
          <HugeiconsIcon icon={Clock01Icon} size={32} aria-hidden="true" />
          {t('schedule.empty')}
        </p>
        <section className="schedule-starters" aria-labelledby="schedule-starters-title">
          <h2 id="schedule-starters-title">{t('schedule.starters.title')}</h2>
          <div className="schedule-starter-grid">
            {recommendations.map(({ key, rule, clock }) => {
              const name = t('schedule.starters.' + key + '.name')
              const prompt = t('schedule.starters.' + key + '.prompt')
              const attachments = key === 'onboarding' ? onboardingAttachments(i18n.language, onboardingSampleFiles) : undefined
              return <button key={key} type="button" className="schedule-starter" aria-haspopup="dialog"
                onClick={() => {
                  if (attachments && !supportsOnboardingSamples()) { toast(t('schedule.starters.onboarding.outdated')); return }
                  edit({ ...blankPlan(dateKey(day)), name, prompt, rule, clock, attachments })
                }}>
                <small><HugeiconsIcon icon={Clock01Icon} size={14} aria-hidden="true"/>{ruleText(rule, i18n.language, t)} · {wallTimeText(clock, i18n.language)}</small>
                <strong>{name}</strong><span className="schedule-starter-prompt">{prompt}</span>
                {attachments && <span className="schedule-starter-files">
                  <span>{t('schedule.starters.onboarding.examples')}</span>
                  {attachments.map(file => <span className="schedule-starter-file" key={file.uri}><FileTypeIcon path={file.name} variant="attachment" size={13}/>{file.name}</span>)}
                </span>}
              </button>
            })}
          </div>
        </section>
        </>
      ) : weekMode ? (<WeekBoard day={day} choose={d=>changeQuery({day:dateKey(d)})} plans={plans} events={data.events} query={search} menu={menu} focusSlot={focusSlot} openPlan={openPlan} open={e=>{
        const params=new URLSearchParams({due:String(e.due)})
        if(e.runId)params.set('run',e.runId)
        void navigate('/schedules/'+encodeURIComponent(e.plan)+'?'+params,{state:{from:back}})
      }}/>) : history ? (
        <section className="schedule-list">
          <div className="schedule-history-tools">
            <label className="schedule-search-field" title={t('schedule.searchRuns')}>
              <HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true"/><input type="search" aria-label={t('schedule.searchRuns')} placeholder={t('schedule.searchRuns')} value={runQuery} onChange={e => changeQuery({keyword:e.target.value})}/>
            </label>
            {([
              ['status','allStatuses',status,statusOptions],
              ['trigger','allTypes',trigger,['scheduled','manual']],
              ['plan','allTasks',runPlan ?? '',Array.from(taskNames.keys())],
            ] as const).map(([key,label,value,options]) => {
              const all = t('schedule.' + label)
              const optionText = (opt: string) => !opt ? all : key === 'plan' ? taskNames.get(opt) ?? opt
                : key === 'status' && (opt === 'running' || opt === 'created' || opt === 'completed') ? t(runStatusKey(opt === 'completed' ? 'idle' : opt)) : t('schedule.' + opt)
              return <Select key={key} value={value} onValueChange={next => changeQuery({[key]:next ?? ''})}>
                {key === 'plan' ? <HistoryTaskName name={optionText(value)} label={all}/> : <SelectTrigger size="sm" className="history-select" data-filter={key} aria-label={all} indicator={<ScheduleChevron/>}>
                  <SelectValue><span className="truncate">{optionText(value)}</span></SelectValue>
                </SelectTrigger>}
                <SelectContent>
                  {['', ...options].map(opt => key === 'plan' ? <HistoryTaskName key={opt} option={opt} name={optionText(opt)} label={all}/> : <SelectItem key={opt} value={opt}>{optionText(opt)}</SelectItem>)}
                </SelectContent>
              </Select>
            })}
          </div>
          <div className="history-summary"><small role="status">{filtered ? t('schedule.matchingRunCount',{count:visibleRuns.length}) : t('schedule.runTab')}</small>
            {filtered && <button onClick={() => changeQuery({keyword:'',status:'',trigger:'',plan:''})}>{t('schedule.resetFilters')}</button>}
          </div>
          <RecordList runs={visibleRuns} zone={historyZone} open={openRun} onRemove={runActions.ask} onReview={runActions.review} refresh={refresh} />
          {!visibleRuns.length && <p className="schedule-empty">{t(filtered ? 'schedule.noMatchingRuns' : 'schedule.noRuns')}</p>}
        </section>
      ) : (
        <section className="schedule-list">
          <div className="schedule-grid">
            {matchingPlans
              .map((p) => (
                <SchedulePlanCard key={p.id} name={p.name} prompt={p.prompt} color={p.color}
                  open={() => openPlan(p)} controls={<>{toggle(p)}{menu(p)}</>}
                  timeHint={p.enabled && p.next > 0 ? [dateText(p.next, i18n.language, p.displayZone || p.zone || undefined), p.displayZone || p.zone].filter(Boolean).join(' · ') : p.displayZone || p.zone}
                  nextLabel={p.enabled && p.next > 0 ? t('schedule.next') : undefined}
                  next={!p.enabled ? t('schedule.paused') : p.next > 0 ? nextRunText(p.next, i18n.language, p.displayZone || p.zone, t) : t('schedule.noNext')}
                  frequency={[p.originSession && t('schedule.fromChat'),ruleText(p.rule, i18n.language, t), !p.originSession && (!p.enabled || p.next <= 0) && !p.rule.startsWith('interval:') && p.clock && wallTimeText(p.clock, i18n.language)].filter(Boolean).join(' ')} />
              ))}
          </div>
          {matchingPlans.length === 0 && (
            <div className="schedule-empty">
              <HugeiconsIcon icon={Clock01Icon} size={28} />
              <h2>{t('schedule.noMatch')}</h2>
            </div>
          )}
        </section>
      )}
      {supported && !planId && !history && !weekMode && clientSessionReads.remindersAvailable() && <SessionRemindersPage embedded />}
      {relatedDialogs}
    </main>
  )
}
