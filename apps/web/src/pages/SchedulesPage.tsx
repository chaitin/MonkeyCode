import { useEffect, useRef, useState } from 'react'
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
import { ruleText } from '@/features/schedules/rule-text'
import { ScheduleDetail } from './ScheduleDetail'
import { ScheduleActionsMenu, useRunRemoval } from './ScheduleRunActions'
import {
  blankPlan,
  useScheduleData,
  scheduleRequest,
  scheduleWriteError,
  dateText,
  runLink,
  runStatus,
  runDetailLink,
  type Plan,
  type Run,
} from '@/features/schedules/data'
import { onScheduleFinished, supportsScheduleCalendar, supportsPlanFields, supportsCustomPlanColors, supportsPlanAttachments, supportsIntervalPlans, supportsPlanTimeRanges } from '@/services/acp'
import { labelColorStyle } from '@/features/schedules/label-color'
import { DateMenu, WeekBoard, dateKey, fromDateKey, localDay, weekStart } from './ScheduleWeek'
import { manualRunKey, ManualRunStorageError, submitManualRun } from '@/features/schedules/manual-run'
import { useSessions } from '@/features/sessions/store'
import { host } from '@/services/host'
import './schedules.css'

export function ScheduleNotifications() {
  const { t } = useTranslation(),
    navigate = useNavigate()
  useEffect(
    () =>
      onScheduleFinished((n) => {
        const title = t('schedule.doneTitle', {name:n.name, status:t('schedule.' + n.status)})
        const scope = n.session && useSessions.getState().notificationScope
        if (scope && n.session) {
          void host.showSessionNotification?.({...scope, id:n.id, sessionId:n.session, kind:'success', title, body:n.body || n.name}).catch(() => {})
        }
        toast(
          title,
          {
            description:n.body,
            action: {
              label: t('schedule.open'),
              onClick: () => n.plan && n.id
                ? navigate(runDetailLink({plan:n.plan, id:n.id}), {state:{from:'/schedules?tab=runs'}})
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
  onRemove,
  selected,
}: {
  runs: Run[]
  open: (r: Run) => void
  onRemove?: (r: Run) => void
  selected?: string | null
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
          aria-current={selected === r.id ? 'true' : undefined}
          onClick={() => open(r)}
        >
          <span>
            <strong>{r.name}</strong>
            <small>
              {dateText(r.due, i18n.language)} ·{' '}
              {t('schedule.' + (r.manual ? 'manual' : 'scheduled'))}
              {r.missedCount ? ' · ' + t('schedule.offlineMissed', {count:r.missedCount}) : ''}
            </small>
          </span>
          {badge}
        </button>
        {onRemove && <ScheduleActionsMenu name={r.name} run={r} onRemove={onRemove}/>}
        </div>
        )
      })}
    </div>
  )
}
export function ScheduleRail({ plan, sessionId }: { plan: string; sessionId: string }) {
  const { t } = useTranslation(),
    navigate = useNavigate(),
    [q] = useSearchParams(),
    [expanded, set] = useState(() => window.innerWidth > 740), [editing,edit]=useState<Plan|null>(null)
  const location=useLocation(), { data, error, refresh } = useScheduleData({kind:'detail',plan,exact:q.get('run')})
  const current=data?.plans.find(p=>p.id===plan), back=listLocation(location.state)
  const record=data?.runs.find(r=>r.id===q.get('run')&&r.session===sessionId), revealed=useRef('')
  const loaded=useSessions(s=>!!sessionId && s.views[sessionId]?.historySeq!==undefined && !s.views[sessionId]?.loading)
  useEffect(()=>{if(!record?.anchor||!sessionId||!loaded)return;const key=record.id+':'+record.anchor;if(revealed.current===key)return;revealed.current=key;useSessions.getState().revealMessage(sessionId,record.anchor,null,{byId:true})},[loaded,sessionId,record])
  return (
    <div className="schedule-rail-slot" data-collapsed={!expanded || undefined}>
    <aside className={'schedule-rail ' + (!expanded ? 'collapsed' : '')} aria-label={t('schedule.history')}>
      <div className="schedule-rail-header">
        <button
          className="schedule-rail-toggle"
          aria-expanded={expanded}
          aria-label={t(expanded ? 'schedule.hide' : 'schedule.show')}
          onClick={() => set(!expanded)}
        >
          <HugeiconsIcon icon={Clock01Icon} size={17} />
          {expanded && t('schedule.history')}
        </button>
        {expanded && <ScheduleActionsMenu name={t('schedule.history')}>
          <DropdownMenuItem onClick={() => navigate('/schedules/'+encodeURIComponent(plan),{state:{from:back}})}>{t('schedule.planDetail')}</DropdownMenuItem>
          {current && <DropdownMenuItem onClick={() => edit(current)}>{t('schedule.editPlan')}</DropdownMenuItem>}
        </ScheduleActionsMenu>}
      </div>
      {expanded && (error ? (
        <button onClick={() => void refresh()}>{t('schedule.refresh')}</button>
      ) : data && (
        <RecordList
          runs={data.runs}
          selected={q.get('run')}
          open={(r) => { navigate(r.status === 'unknown' ? runDetailLink(r) : runLink(r),{state:{from:back}});if(window.innerWidth<=740)set(false) }}
        />
      ))}
      {editing&&<ScheduleEditor timeRanges={supportsPlanTimeRanges()} intervals={supportsIntervalPlans()} fields={supportsPlanFields()} customColors={supportsCustomPlanColors()} attachmentsEnabled={supportsPlanAttachments()} plan={editing} close={()=>edit(null)} saved={removed=>{edit(null);void refresh();toast(t(removed?'schedule.removedPlan':'schedule.saved'))}}/>}
    </aside>
    </div>
  )
}

function listLocation(state: unknown) {const from=(state as {from?:unknown}|null)?.from;return typeof from==='string' && (from==='/schedules'||from.startsWith('/schedules?'))?from:'/schedules'}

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
    {(['title', 'history'] as const).map(key => <button key={key} type="button"
      aria-pressed={history === (key === 'history')} onClick={() => openList(key === 'history')}>
      {t('schedule.' + key)}
    </button>)}
  </SlidingTrack>
}

function planStatus(p: Plan) {
  return !p.enabled ? 'paused' : p.next > 0 ? 'active' : 'ended'
}

export function SchedulesPage() {
  const { open: sidebarOpen, isMobile } = useSidebar()
  const { t, i18n } = useTranslation(),
    navigate = useNavigate(),
    { planId } = useParams(),
    [q, setQ] = useSearchParams(), location=useLocation()
  const history=q.get('tab')==='runs', calendarAvailable=supportsScheduleCalendar(), weekMode=!planId&&!history&&q.get('layout')!=='cards'&&calendarAvailable,
    day=fromDateKey(q.get('day')), start=weekStart(day),
    { data, error, supported, refresh } = useScheduleData(planId ? {kind:'detail',plan:planId,exact:q.get('run')}
      : weekMode ? {kind:'week',start:+start,end:+localDay(start,7)} : {kind:history?'history':'cards'})
  const [search,setSearch]=useState('');const changeQuery=(values:Record<string,string>)=>setQ(prev=>{const n=new URLSearchParams(prev);for(const [k,v] of Object.entries(values)){if(v)n.set(k,v);else n.delete(k)}return n},{replace:true})
  const [createdId, setCreatedId] = useState('')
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
  const removal = useRunRemoval(refresh, r => {if (planId && r.id === q.get('run')) {
    if (!data?.plans.some(p=>p.id===planId)) navigate(back,{replace:true})
    else setQ(prev=>{const next=new URLSearchParams(prev);next.delete('run');return next},{replace:true,state:location.state})
  }})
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
    navigate(r.status === 'unknown' ? runDetailLink(r) : runLink(r), {state:{from:back}})
  }
  const openPlan = (p: Plan) => {
    navigate('/schedules/'+encodeURIComponent(p.id),{state:{from:back}})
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
      if (name === 'remove' && planId) navigate('/schedules')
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
  const toggle = (p: Plan) => planStatus(p) === 'ended' ? (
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
  const menu = (p: Plan) => (
    <ScheduleActionsMenu name={p.name}>
        <DropdownMenuItem onClick={() => edit(p)}>
          {t('schedule.edit')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onClick={() => runNow(p)}>
          {runLabel(p.id)}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            setConfirm({ kind: 'remove', id: p.id, revision: p.revision })
          }
        >
          {t('schedule.remove')}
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
    <main className={'schedule-page'+(planId?' sd-page':weekMode?' sw-page':'')}>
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
        {calendarAvailable&&<button className="sw-layout" aria-label={t(weekMode?'schedule.cardsView':'schedule.weekView')} title={t(weekMode?'schedule.cardsView':'schedule.weekView')} onClick={()=>changeQuery({layout:weekMode?'cards':''})}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{weekMode?<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>:<path d="M3 5h18v16H3zM3 10h18M7 3v4m10-4v4"/>}</svg></button>}
        {weekMode&&<DateMenu day={day} choose={d=>changeQuery({day:dateKey(d)})}/>}
        {!weekMode && data && !error && <div className="schedule-filters">
          {['all', 'active', 'paused', 'ended'].map(f => (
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
          controls={plan && <>
            <button type="button" className="schedule-create schedule-primary" disabled={busy} onClick={() => runNow(plan)}>
              <HugeiconsIcon icon={PlayIcon} size={15} aria-hidden="true"/>{runLabel(plan.id)}
            </button>
            {menu(plan)}
          </>}
          outcome={selected ? (
              <div className="schedule-outcome">
                <div className="sd-outcome-title"><h3>{t('schedule.runDetail')}</h3><b data-status={runStatus(selected)}>{t('schedule.' + runStatus(selected))}</b></div>
                {(selected.missedCount || selected.detail) ? <p>{selected.missedCount ? t('schedule.offlineMissed', {count:selected.missedCount}) : t(['schedule.' + selected.detail, 'errors.codes.' + selected.detail], {defaultValue: selected.detail})}</p> : null}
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
          records={runs.length > 0 && <RecordList
              runs={runs}
              onRemove={removal.ask}
              selected={selected?.id}
              open={openRun}
            />}
        />
      ) : weekMode ? (<>{!plans.length?<div className="schedule-empty"><h2>{t('schedule.empty')}</h2><p>{t('schedule.emptyHelp')}</p></div>:<WeekBoard day={day} choose={d=>changeQuery({day:dateKey(d)})} plans={plans} events={data.events} query={search} menu={menu} focusSlot={focusSlot} openPlan={openPlan} open={e=>{
        const params=new URLSearchParams({due:String(e.due)})
        if(e.runId)params.set('run',e.runId)
        navigate('/schedules/'+encodeURIComponent(e.plan)+'?'+params,{state:{from:back}})
      }}/>}</>) : history ? (
        <section className="schedule-list">
          <small>{t('schedule.runTab')}</small>
          <RecordList runs={runs} open={r=>navigate(runDetailLink(r),{state:{from:back}})} />
          {runs.length === 0 && <p className="schedule-empty">{t('schedule.noRuns')}</p>}
        </section>
      ) : (
        <section className="schedule-list">
          <div className="schedule-grid">
            {matchingPlans
              .map((p) => (
                <article key={p.id} className="schedule-card" data-plan-color={p.color||undefined} style={labelColorStyle(p.color)}>
                  <div className="schedule-card-head">
                    <button
                      className="schedule-name"
                      onClick={() => openPlan(p)}
                    >
                      {p.name}
                    </button>
                    {toggle(p)}
                    {menu(p)}
                  </div>
                  <p>{p.prompt}</p>
                  <footer>
                    <span>
                      <HugeiconsIcon icon={Clock01Icon} size={14} />
                      {ruleText(p.rule, i18n.language, t)} {!p.rule.startsWith('interval:') && p.clock}
                    </span>
                    <small title={p.zone}>
                      {planStatus(p) === 'active'
                        ? t('schedule.next') +
                          ' ' +
                          dateText(p.next, i18n.language, p.zone)
                        : t('schedule.' + planStatus(p))}
                    </small>
                  </footer>
                </article>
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
          timeRanges={supportsPlanTimeRanges()} intervals={supportsIntervalPlans()} fields={supportsPlanFields()} customColors={supportsCustomPlanColors()} attachmentsEnabled={supportsPlanAttachments()} key={editing.id}
          plan={editing}
          close={() => edit(null)}
          saved={removed => {
            if (!removed && editing.revision === 0) {
              setSearch('')
              setCreatedId(editing.id)
              if (calendarAvailable) {
                if (!weekMode) changeQuery({tab:'', layout:''})
              } else if (history) changeQuery({tab:''})
            }
            edit(null)
            setFilter('all')
            void refresh()
            if (removed || editing.revision > 0) toast(t(removed?'schedule.removedPlan':'schedule.saved'))
          }}
        />
      )}
      {removal.dialog}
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
