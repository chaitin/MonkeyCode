import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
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
  Cancel01Icon,
} from '@hugeicons/core-free-icons'
import {
  DropdownMenuItem,
} from '@monkeyai/ui/components/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@monkeyai/ui/components/dialog'
import { ScheduleEditor } from './ScheduleEditor'
import { ScheduleRunPicker } from './ScheduleRunPicker'
import { ruleText } from '@/features/schedules/rule-text'
import { ScheduleDetail } from './ScheduleDetail'
import { ScheduleActionsMenu } from './ScheduleRunActions'
import {
  blankPlan,
  useScheduleData,
  scheduleRequest,
  scheduleWriteError,
  dateText,
  nextRunText,
  runLink,
  runStatus,
  runDetailLink,
  type Plan,
  type Run,
} from '@/features/schedules/data'
import { onScheduleFinished, supportsScheduleCalendar, supportsPlanFields, supportsCustomPlanColors, supportsPlanAttachments, supportsIntervalPlans, supportsPlanMediaModels } from '@/services/acp'
import { SchedulePlanCard } from './SchedulePlanCard'
import { DateMenu, WeekBoard, dateKey, fromDateKey, localDay, weekStart } from './ScheduleWeek'
import { manualRunKey, ManualRunStorageError, submitManualRun } from '@/features/schedules/manual-run'
import { useSessions } from '@/features/sessions/store'
import { host } from '@/services/host'
import './schedules.css'

function listLocation(state: unknown) {const from=(state as {from?:unknown}|null)?.from;return typeof from==='string' && (from==='/schedules'||from.startsWith('/schedules?'))?from:'/schedules'}

export function ScheduleNotifications() {
  const { t } = useTranslation(),
    navigate = useNavigate()
  useEffect(
    () =>
      onScheduleFinished((n) => {
        const status = runStatus(n)
        const title = status === 'completed' ? t('notifications.success')
          : status === 'failed' ? t('notifications.error') : t('schedule.' + status)
        const scope = n.session && useSessions.getState().notificationScope
        if (scope && n.session) {
          void host.showSessionNotification?.({...scope, id:n.id, sessionId:n.session, kind:status === 'failed' ? 'error' : 'success', title, body:n.name}).catch(() => {})
        }
        const show = status === 'completed' ? toast.success : status === 'failed' ? toast.error : toast
        show(
          title,
          {
            className: 'session-toast',
            description: status === 'failed' ? <span className="session-toast-session" title={n.name}>{n.name}</span> : n.name,
            duration: status === 'failed' ? 8000 : 4000,
            closeButton: true,
            action: {
              label: t('schedule.open'),
              onClick: () => n.plan && n.id
                ? navigate('/schedules?tab=runs&plan=' + encodeURIComponent(n.plan))
                : navigate('/schedules?tab=runs'),
            },
          },
        )
      }),
    [t, navigate],
  )
  return null
}
function RecordList({
  runs,
  open,
}: {
  runs: Run[]
  open: (r: Run) => void
}) {
  const { t, i18n } = useTranslation()
  return (
    <div className="schedule-records">
      {runs.map((r) => {
        const status = runStatus(r)
        const badge = <b data-status={status}>{t('schedule.' + status)}</b>
        return (
        <div className="schedule-record-row" key={r.id}>
        <button
          className="schedule-record"
          onClick={() => open(r)}
        >
          <span>
            <strong>{r.name}</strong>
            <small>
              {dateText(r.due, i18n.language)} ·{' '}
              {t('schedule.' + (r.manual ? 'manual' : 'scheduled'))}
            </small>
          </span>
          {badge}
        </button>
        </div>
        )
      })}
    </div>
  )
}
export function ScheduleRunMenu({ plan, sessionId }: { plan: string; sessionId: string }) {
  const navigate = useNavigate(), location = useLocation()
  const [q] = useSearchParams(), selected = q.get('run'), back = listLocation(location.state)
  const { data, error, refresh } = useScheduleData({kind:'detail', plan, exact:selected})
  const current = data?.plans.find(p => p.id === plan)
  const record = data?.runs.find(r => r.id === selected && r.session === sessionId)
  const revealed = useRef(''), loaded = useSessions(s => s.views[sessionId]?.historySeq !== undefined && !s.views[sessionId]?.loading)
  useEffect(() => {
    if (!record?.anchor || !loaded) return
    const key = record.id + ':' + record.anchor
    if (revealed.current === key) return
    revealed.current = key
    useSessions.getState().revealMessage(sessionId, record.anchor, null, {byId:true})
  }, [loaded, sessionId, record])
  return <ScheduleRunPicker runs={data?.runs} selected={selected} zone={current?.zone} error={error} onRetry={refresh}
      onSelect={r => navigate(recordLink(r), {state:{from:back}})}
      onDetails={() => navigate('/schedules/' + encodeURIComponent(plan), {state:{from:back}})} />
}

function ScheduleTabs() {
  const { t } = useTranslation(), navigate = useNavigate(), location = useLocation()
  const list = location.pathname === '/schedules' ? location.search : listLocation(location.state).slice('/schedules'.length)
  const params = new URLSearchParams(list), history = params.get('tab') === 'runs'
  function openList(runs: boolean) {
    if (location.pathname === '/schedules' && runs === history) return
    const next = new URLSearchParams(params)
    if (runs) next.set('tab', 'runs')
    else next.delete('tab')
    navigate('/schedules' + (next.size ? '?' + next.toString() : ''))
  }
  return <SlidingTrack className="schedule-tabs" indicatorClassName="schedule-tab-indicator">
    {(['taskList', 'history'] as const).map(key => <button key={key} type="button"
      aria-pressed={history === (key === 'history')} onClick={() => openList(key === 'history')}>
      {t('schedule.' + key)}
    </button>)}
  </SlidingTrack>
}

function recordLink(r: Run) {
  const status = runStatus(r)
  return status === 'failed' || status === 'notRun' ? runDetailLink(r) : runLink(r)
}
function planStatus(p: Plan) {
  return p.enabled ? 'active' : 'paused'
}

const layoutKey = 'monkeyai.schedules.layout'
function readLayout(): 'cards' | 'week' {
  try { return window.localStorage.getItem(layoutKey) === 'week' ? 'week' : 'cards' }
  catch { return 'cards' }
}

export function SchedulesPage() {
  const { open: sidebarOpen, isMobile } = useSidebar()
  const { t, i18n } = useTranslation(),
    navigate = useNavigate(),
    { planId } = useParams(),
    [q, setQ] = useSearchParams(), location=useLocation()
  const [preferredLayout, setPreferredLayout] = useState(readLayout)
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
  const back=planId?listLocation(location.state):location.pathname+location.search
  const [editing, edit] = useState<Plan | null>(null),
    [filter, setFilter] = useState('all'),
    [confirm, setConfirm] = useState<{
      kind: 'remove' | 'review'
      id: string
      revision?: number
    } | null>(null),
    [busy, setBusy] = useState(false),
    [startingPlan, setStartingPlan] = useState<string | null>(null),
    lock = useRef(false)
  const ready = useSessions((s) => s.ready)
  const runs = data?.runs ?? [],
    plans = data?.plans ?? [],
    plan = plans.find((p) => p.id === planId),
    latest=runs.reduce<Run|undefined>((a,b)=>!a||a.due<b.due?b:a,undefined),
    due=Number(q.get('due')), selected=q.has('run')?runs.find(r=>r.id===q.get('run')):due?runs.find(r=>!r.manual&&r.due===due):latest
  const scope = useSessions((s) => s.notificationScope)
  const runLabel = (id: string) => {
    if (startingPlan === id) return t('schedule.starting')
    try { if (scope && localStorage.getItem(manualRunKey(scope, id))) return t('schedule.confirmRun') } catch { /* 点击时提示无法安全提交。 */ }
    return t('schedule.run')
  }
  const openRun = (r: Run) => {
    navigate(recordLink(r), {state:{from:back}})
  }
  const openPlan = (p: Plan) => {
    navigate('/schedules/'+encodeURIComponent(p.id),{state:{from:back}})
  }
  const openRecords = (p: Plan) => {
    navigate('/schedules?tab=runs&plan=' + encodeURIComponent(p.id))
  }
  const duplicate = (p: Plan) => {
    edit({ ...p, id: crypto.randomUUID(), revision: 0, enabled: false, next: 0, name: p.name + ' · ' + t('schedule.duplicatePlan') })
  }
  async function act(name: string, params: Record<string, unknown>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      if (name === 'run') {
        setStartingPlan(params.id as string)
        if (!scope) throw new ManualRunStorageError()
        let storage: Storage
        try { storage = window.localStorage } catch { throw new ManualRunStorageError() }
        const {receipt} = await submitManualRun(storage, manualRunKey(scope, params.id as string), requestId => scheduleRequest<Run>('run', { ...params, requestId }))
        // 旧运行时只确认受理，不据此猜测本轮已经运行或仍在排队。
        toast(receipt?.status ? t('schedule.doneTitle', {name: receipt.name, status: t('schedule.' + runStatus(receipt))}) : t('schedule.runConfirmed'))
      } else await scheduleRequest(name, params)
      setConfirm(null)
      if (name === 'remove' && planId) navigate(back, {replace:true})
      await refresh()
    } catch (e) {
      toast.error(t(e instanceof ManualRunStorageError ? 'schedule.retryStorage' : scheduleWriteError(e)))
      await refresh()
    } finally {
      setBusy(false)
      setStartingPlan(null)
      lock.current = false
    }
  }
  const runNow = (p: Plan) => {
    void act('run', { id: p.id })
  }
  const toggle = (p: Plan) => p.enabled && p.next <= 0 ? (
    <button type="button" className="schedule-adjust-validity" disabled={busy} onClick={() => edit(p)}>
      {t('schedule.adjustValidity')}
    </button>
  ) : (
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
  const menu = (p: Plan, extra?: ReactNode) => (
    <ScheduleActionsMenu name={p.name}>
        {extra}
        <DropdownMenuItem onClick={() => edit(p)}>
          <HugeiconsIcon icon={Edit02Icon} size={15} aria-hidden="true"/>{t('schedule.edit')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onClick={() => runNow(p)}>
          <HugeiconsIcon icon={PlayIcon} size={15} aria-hidden="true"/>{runLabel(p.id)}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => duplicate(p)}>
          <HugeiconsIcon icon={Copy01Icon} size={15} aria-hidden="true"/>{t('schedule.duplicatePlan')}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="schedule-menu-danger"
          onClick={() =>
            setConfirm({ kind: 'remove', id: p.id, revision: p.revision })
          }
        >
          <HugeiconsIcon icon={Delete02Icon} size={15} aria-hidden="true"/>{t('schedule.remove')}
        </DropdownMenuItem>
    </ScheduleActionsMenu>
  )
  const matchingPlans=plans.filter(p=>(filter==='all'||filter===planStatus(p))&&(p.name+' '+p.prompt).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const count = (f: string) =>
    plans.filter((p) => f === 'all' || f === planStatus(p)).length
  const sidebarToggle = (isMobile || !sidebarOpen) && (
    <SidebarTrigger className="schedule-sidebar-toggle" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />
  )
  return (
    <main className={'schedule-page'+(weekMode?' sw-page':'')}>
      <header className="schedule-header">
        {sidebarToggle}
        <ScheduleTabs />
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
          <input type="search" className="sw-search" aria-label={t('schedule.search')} placeholder={t('schedule.search')} value={search} onChange={e=>setSearch(e.target.value)}/>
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
        <ScheduleDetail
          plan={plan}
          name={selected?.name}
          status={plan && planStatus(plan)}
          repeat={plan?.rule ? ruleText(plan.rule, i18n.language, t) : undefined}
          toggle={plan && toggle(plan)}
          lastRun={latest}
          onClose={() => navigate(back, {replace:true})}
          controls={plan && <>
            <button type="button" className="schedule-create schedule-primary" disabled={busy} onClick={() => runNow(plan)}>
              <HugeiconsIcon icon={PlayIcon} size={15} aria-hidden="true"/>{runLabel(plan.id)}
            </button>
            <button type="button" className="schedule-more" aria-label={t('schedule.edit')} title={t('schedule.edit')} onClick={() => edit(plan)}>
              <HugeiconsIcon icon={Edit02Icon} size={16} aria-hidden="true"/>
            </button>
            {menu(plan, <DropdownMenuItem onClick={() => openRecords(plan)}>
              <HugeiconsIcon icon={Clock01Icon} size={15} aria-hidden="true"/>{t('schedule.taskRecords')}
            </DropdownMenuItem>)}
          </>}
          outcome={selected ? (
              <div className="schedule-outcome">
                <div className="sd-outcome-title"><h3>{t('schedule.runDetail')}</h3><b data-status={runStatus(selected)}>{t('schedule.' + runStatus(selected))}</b></div>
                {selected.missedCount ? <p>{t('schedule.offlineMissed', {count:selected.missedCount})}</p>
                  : selected.detail ? <p>{t(['schedule.' + selected.detail, 'errors.codes.' + selected.detail], {defaultValue: selected.detail})}</p>
                  : ['queued','cancelled','skipped','missed','unknown','reviewed'].includes(selected.status) ? <p>{t('schedule.' + selected.status)}</p> : null}
                <small>
                  {dateText(selected.due, i18n.language)} ·{' '}
                  {t(
                    selected.manual ? 'schedule.manual' : 'schedule.scheduled',
                  )}
                  {selected.started > 0 &&
                    ' · ' +
                      t('schedule.started') +
                      ' ' +
                      dateText(selected.started, i18n.language)}
                </small>
                {selected.session ? (
                  <button onClick={() => navigate(runLink(selected),{state:{from:back}})}>
                    {t('schedule.view')} →
                  </button>
                ) : selected.status !== 'running' && selected.status !== 'queued' && !selected.detail ? (
                  <p>{t('schedule.noSession')}</p>
                ) : null}
                {selected.status === 'unknown' && (
                  <button
                    onClick={() =>
                      setConfirm({ kind: 'review', id: selected.id })
                    }
                  >
                    {t('schedule.review')}
                  </button>
                )}
              </div>
            ) : q.has('run') ? (
              <p className="sd-archived">{t('schedule.missingRun')}</p>
            ) : due ? <p className="sd-archived">{dateText(due,i18n.language)} · {t('schedule.pendingOccurrence')}</p> : null}
        />
      ) : weekMode ? (<>{!plans.length?<div className="schedule-empty"><h2>{t('schedule.empty')}</h2><p>{t('schedule.emptyHelp')}</p></div>:<WeekBoard day={day} choose={d=>changeQuery({day:dateKey(d)})} plans={plans} events={data.events} query={search} menu={menu} focusSlot={focusSlot} openPlan={openPlan} open={e=>{
        const params=new URLSearchParams({due:String(e.due)})
        if(e.runId)params.set('run',e.runId)
        navigate('/schedules/'+encodeURIComponent(e.plan)+'?'+params,{state:{from:back}})
      }}/>}</>) : history ? (
        <section className="schedule-list">
          {runPlan ? <div className="schedule-run-scope">
            <span className="schedule-run-chip">
              <span>{t('schedule.taskList')} <b>{plans.find(p => p.id === runPlan)?.name ?? runPlan}</b></span>
              <button type="button" aria-label={t('schedule.clearRunFilter')} onClick={() => changeQuery({plan:''})}><HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden="true"/></button>
            </span>
            <span className="schedule-run-note">{t('schedule.filteredRuns', {name: plans.find(p => p.id === runPlan)?.name ?? runPlan, count: runs.length})}</span>
            <button type="button" className="schedule-run-clear" onClick={() => changeQuery({plan:''})}>{t('schedule.clearRunFilter')}</button>
          </div> : <small>{t('schedule.runTab')}</small>}
          <RecordList runs={runs} open={openRun} />
          {runs.length === 0 && <p className="schedule-empty">{t('schedule.noRuns')}</p>}
        </section>
      ) : (
        <section className="schedule-list">
          <div className="schedule-grid">
            {matchingPlans
              .map((p) => (
                <SchedulePlanCard key={p.id} name={p.name} prompt={p.prompt} color={p.color}
                  open={() => openPlan(p)} controls={<>{toggle(p)}{menu(p)}</>}
                  timeHint={p.enabled && p.next > 0 ? [dateText(p.next, i18n.language, p.zone || undefined), p.zone].filter(Boolean).join(' · ') : p.zone}
                  nextLabel={p.enabled && p.next > 0 ? t('schedule.next') : undefined}
                  next={!p.enabled ? t('schedule.paused') : p.next > 0 ? nextRunText(p.next, i18n.language, p.zone) : t('schedule.noNext')}
                  frequency={[ruleText(p.rule, i18n.language, t), (!p.enabled || p.next <= 0) && !p.rule.startsWith('interval:') && p.clock].filter(Boolean).join(' ')} />
              ))}
          </div>
          {matchingPlans.length === 0 && (
            <div className="schedule-empty">
              <HugeiconsIcon icon={Clock01Icon} size={28} />
              <h2>{t(plans.length ? 'schedule.noMatch' : 'schedule.empty')}</h2>
              {!plans.length && <p>{t('schedule.emptyHelp')}</p>}
            </div>
          )}
        </section>
      )}
      {editing && (
        <ScheduleEditor
          mediaModelsEnabled={supportsPlanMediaModels()}
          intervals={supportsIntervalPlans()} fields={supportsPlanFields()} customColors={supportsCustomPlanColors()} attachmentsEnabled={supportsPlanAttachments()} key={editing.id}
          plan={editing}
          close={() => edit(null)}
          saved={() => {
            if (editing.revision === 0) {
              setSearch('')
              setCreatedId(editing.id)
              if (calendarAvailable) {
                if (!weekMode) changeQuery({tab:'', layout:'', day:dateKey(day)})
              } else if (history) changeQuery({tab:''})
            }
            edit(null)
            setFilter('all')
            void refresh()
            if (editing.revision > 0) toast(t('schedule.saved'))
          }}
        />
      )}
      {confirm && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) setConfirm(null)
          }}
        >
          <DialogContent>
            <DialogTitle>
              {t(
                confirm.kind === 'remove'
                  ? 'schedule.remove'
                  : 'schedule.review',
              )}
            </DialogTitle>
            <p>
              {t(
                confirm.kind === 'remove'
                  ? 'schedule.confirmDelete'
                  : 'schedule.confirmReview',
              )}
            </p>
            <div className="schedule-confirm">
              <button disabled={busy} onClick={() => setConfirm(null)}>
                {t('schedule.cancel')}
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void act(
                    confirm.kind,
                    confirm.kind === 'remove'
                      ? { id: confirm.id, revision: confirm.revision }
                      : { id: confirm.id },
                  )
                }
              >
                {t(
                  confirm.kind === 'remove'
                    ? 'schedule.remove'
                    : 'schedule.review',
                )}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </main>
  )
}
