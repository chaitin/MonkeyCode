import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@monkeyai/ui/components/dialog'
import { DateRangePicker, TimeRangePicker } from './ScheduleRanges'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { isChatModel } from '@monkeyai/protocol'
import { useProjects } from '@/features/projects/store'
import { useSettings } from '@/features/settings/store'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { thinkingChoices } from '@/features/sessions/thinking'
import { ConversationComposer } from '@/features/sessions/ConversationComposer'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { ExpertChip } from '@/widgets/capabilities/ExpertChip'
import { useCapabilitySelection } from '@/widgets/capabilities/useCapabilitySelection'
import { useDraftResourceChange } from '@/widgets/capabilities/useDraftResourceChange'
import { usePrepareSkillCommand } from '@/widgets/capabilities/usePrepareSkillCommand'
import { draftSkillCommands, replaceDraftChange } from '@/widgets/capabilities/capability-choices'
import { ProjectFolderSelect } from '@/features/projects/ProjectFolderSelect'
import { searchWorkspaceFiles } from '@/entities/workspace-search/search'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { thinkingForModel, thinkingFromValue, thinkingValue, type ThinkingChoice } from '@/features/sessions/thinking'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { dateKey } from './ScheduleWeek'
import { ScheduleChevron } from './ScheduleChevron'
import './home.css'
import { scheduleRequest, scheduleWriteError, dateText, type Plan } from '@/features/schedules/data'
import { isCustomLabelColor } from '@/features/schedules/label-color'
import { ColorField } from '@/shared/ui/ColorField'

const labelColors = ['', 'blue', 'mint', 'apricot', 'purple', 'pink', 'sage'] as const

export function ruleText(
  rule: string,
  lang: string,
  t: (key: string, opts?: Record<string, string>) => string,
) {
  if (rule === 'interval') return t('schedule.interval')
  if (rule.startsWith('interval:')) {
    const unit = rule.endsWith('h') ? 'hour' : 'minute'
    const duration = new Intl.NumberFormat(lang, {style:'unit', unit, unitDisplay:'long'}).format(Number(rule.slice(9,-1)))
    return t('schedule.intervalEvery', {duration})
  }
  if (rule === 'daily' || rule === 'weekdays') return t('schedule.' + rule)
  const day = new Intl.DateTimeFormat(lang, {
    weekday: lang.startsWith('zh') ? 'narrow' : 'long',
    timeZone: 'UTC',
  }).format(Date.UTC(2024, 0, 7 + Number(rule)))
  return t('schedule.weekly', { day })
}
export function ScheduleEditor({
  plan,
  close,
  saved, fields = false, customColors = false, attachmentsEnabled = false, intervals = false, timeRanges = false,
}: {
  plan: Plan
  close: () => void
  fields?: boolean
  customColors?: boolean
  attachmentsEnabled?: boolean
  intervals?: boolean
  timeRanges?: boolean
  saved: (removed?:boolean) => void
}) {
  const { t, i18n } = useTranslation(), settings = useSettingsDialog(),
    [draft, set] = useState(() => ({...plan, endClock: plan.endClock ?? (!plan.revision && timeRanges ? '23:59' : undefined), startDate: plan.startDate || (plan.revision ? undefined : dateKey(new Date()))})),
    [more,setMore] = useState(false), [deleting,setDeleting] = useState(false),
    [resources, setResources] = useState<ResourcePreferenceChange[]>(() => {
      try { return plan.resources ? JSON.parse(plan.resources) : [] } catch { return [] }
    }),
    [pickingFiles,setPickingFiles] = useState(false),
    [busy, setBusy] = useState(false),
    lock = useRef(false),
    [error, setError] = useState(''),
    [attempt, retryPreview] = useState(0),
    [result, setResult] = useState<{key: string; next: number | 'error'} | null>(null)
  const previewKey = JSON.stringify([draft.rule, draft.zone, draft.clock, timeRanges && draft.endClock, fields && draft.startDate, fields && draft.endDate, draft.enabled, attempt])
  const isInterval = draft.rule.startsWith('interval:')
  const amount = isInterval ? draft.rule.slice(9,-1) : '15'
  const unit = draft.rule.endsWith('h') ? 'h' : 'm'
  const invalidInterval = isInterval && !/^[1-9][0-9]{0,3}$/.test(amount)
  const preview = result?.key === previewKey ? result.next : null
  const checking = draft.enabled && (preview === null || (typeof preview === 'number' && preview > 0 && preview <= Date.now()))
  const previewFailed = draft.enabled && preview === 'error'
  const noNext = draft.enabled && typeof preview === 'number' && preview <= 0
  const timingBlocked = invalidInterval || checking || previewFailed || noNext
  const catalog = useSettings((s) => s.config?.models),
    models = catalog?.all.filter(isChatModel),
    projects = useProjects((s) => s.projects)
  const effortsFor = (modelID: string): string[] => {
    const model = models?.find(m => m.id === (modelID || catalog?.default_model_id))
    return model ? ['default', ...thinkingChoices(model, catalog?.status?.gatewayBaseUrl ?? undefined).filter(v => v !== 'on' && v !== 'off')] : ['default']
  }
  const changeResource = useDraftResourceChange(plan.id, change => setResources(previous => replaceDraftChange(previous, change)))
  const prepareSkill = usePrepareSkillCommand({ onDraftChange: change => setResources(previous => replaceDraftChange(previous, change)) })
  const {config,total} = useCapabilitySelection({expertId:draft.expert||'',changes:resources})
  const project=projects.find(p=>p.id===draft.project), cwd=project&&!project.missing?project.cwd:''
  const skills=draftSkillCommands(config,draft.expert||'',resources)
  const model = models?.find(m => m.id === (draft.model || catalog?.default_model_id))
  const thinking = model && draft.effort !== 'default' ? thinkingFromValue(draft.effort as ThinkingChoice) : model ? thinkingForModel(catalog?.thinking?.[model.id], model, catalog?.status?.gatewayBaseUrl ?? undefined) : null
  const efforts = effortsFor(draft.model)
  const validEffort = efforts.includes(draft.effort)
  useEffect(() => {
    if (!useSettings.getState().config)
      void useSettings
        .getState()
        .load()
        .catch(() => {})
  }, [])
  useEffect(() => {
    let active = true
    const requestedAt = Date.now()
    if (draft.clock && draft.enabled && !invalidInterval)
      void scheduleRequest<number>('preview', {
        rule: draft.rule,
        zone: draft.zone,
        clock: draft.clock,
        ...(timeRanges && draft.endClock ? {endClock:draft.endClock} : {}),
        ...(fields ? {startDate:draft.startDate, endDate:draft.endDate} : {}),
      }).then(
        (n) => {
          if (active) setResult({key: previewKey, next: Number.isFinite(n) && (n <= 0 || n > requestedAt) ? n : 'error'})
        },
        () => {
          if (active) setResult({key: previewKey, next: 'error'})
        },
      )
    return () => {
      active = false
    }
  }, [draft.clock, draft.rule, draft.zone, draft.enabled, draft.startDate, draft.endDate, fields, previewKey, invalidInterval])
  useEffect(() => {
    if (!draft.enabled || typeof preview !== 'number' || preview <= 0) return
    let refreshed = false, timer: ReturnType<typeof setTimeout>
    const check = () => {
      clearTimeout(timer)
      if (refreshed) return
      const remaining = preview - Date.now()
      if (remaining > 0) {
        // 有效期可能从几个月后才开始；单次计时不能超过浏览器上限。
        timer = setTimeout(check, Math.min(remaining, 2_147_483_647))
      } else {
        refreshed = true
        retryPreview(n => n + 1)
      }
    }
    check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [draft.enabled, preview, previewKey])
  const field = (k: keyof Plan, v: string | boolean) =>
    set((s) => ({ ...s, [k]: v }))
  const select = (k: 'effort' | 'notice', values: string[]) => (
    <select value={k === 'effort' && !validEffort ? '' : draft[k]} onChange={(e) => field(k, e.target.value)}>
      {k === 'effort' && !validEffort && <option value="" disabled>{t(catalog ? 'schedule.invalidEffort' : 'schedule.loading')}</option>}
      {values.map((x) => (
        <option value={x} key={x}>
          {t(k === 'effort' && x !== 'default' ? 'session.thinkingShort.' + x : 'schedule.' + (x === 'all' ? 'every' : x))}
        </option>
      ))}
    </select>
  )
  const hasInput = Boolean(draft.prompt.trim() || draft.attachments?.length)
  const today = dateKey(new Date()), start = draft.startDate || today
  const earliest = plan.revision && start < today ? start : today
  async function save() {
    if (lock.current || pickingFiles || !validEffort || timingBlocked || !hasInput) return
    if (draft.enabled && typeof preview === 'number' && preview <= Date.now()) {
      retryPreview(n => n + 1)
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const prompt = draft.prompt.trim()
      const { id, enabled, revision, startDate, endDate, endClock, color, resources: savedResources, ...spec } = draft
      await scheduleRequest('save', {
        id,
        enabled,
        revision,
        spec: {
          ...spec,
          ...(timeRanges && endClock ? {endClock} : {}),
          ...(fields ? {startDate, endDate, color} : {}),
          resources: resources.length ? JSON.stringify(resources) : '',
          prompt,
          name: draft.name?.trim() || Array.from(prompt.split(/\n/)[0] || draft.attachments?.[0]?.name || '').slice(0, 48).join(''),
        },
      })
      saved()
    } catch (e) {
      const reason = scheduleWriteError(e)
      // 预览后跨过了有效期内最后一个时刻，以实际保存结果为准。
      if (reason === 'schedule.noFutureHint') setResult({key: previewKey, next: 0})
      else setError(t(reason))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const action=t(plan.revision?'schedule.save':'schedule.create')
  async function remove(){
    if(lock.current)return
    lock.current=true;setBusy(true)
    try{await scheduleRequest('remove',{id:plan.id,revision:plan.revision});saved(true)}catch(e){setError(t(scheduleWriteError(e)))}finally{lock.current=false;setBusy(false)}
  }
  const changeModel=(model:string)=>set(s=>({...s,model,effort:effortsFor(model).includes(s.effort)?s.effort:'default'}))
  return <Dialog open onOpenChange={v=>{if(!v&&!busy)close()}}><DialogContent className="schedule-editor" closeLabel={t('schedule.cancel')} style={{width:'min(946px, calc(100vw - 24px))',maxWidth:'min(946px, calc(100vw - 24px))'}}>
    <DialogTitle>{t(plan.revision?'schedule.editPlan':'schedule.createPlan')}</DialogTitle>
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      <input className="schedule-task-title composer-card-field" maxLength={48} value={draft.name??''} placeholder={t('schedule.nameHint')} aria-label={t('schedule.shortName')} onChange={e=>field('name',e.target.value)}/>
      <div className="new-session-entry schedule-prompt-entry">
        <ConversationComposer newSession mode="bypassPermissions" onModeChange={()=>{}} draftKey={'plan:'+plan.id}
          disabled={busy||!validEffort||checking||previewFailed} onSubmit={async()=>{await save()}}
          placeholder={t('schedule.placeholder')} searchFiles={cwd?(query,signal)=>searchWorkspaceFiles({cwd},query,signal):undefined}
          skillCommands={skills} resourceCount={total} skillsLoading={!config} onPrepareSkill={prepareSkill}
          capabilityControl={(close,useSkill)=><ConversationCapabilities expertId={draft.expert||''} disabled={busy} onManage={settings.show} onCloseMenu={close} onUseSkill={useSkill} draft={{changes:resources,onChange:changeResource,onExpertChange:id=>field('expert',id)}} />}
          planEditor={{initialText:plan.prompt,initialFiles:plan.attachments,attachmentsEnabled,onPickingChange:setPickingFiles,onText:(prompt,files)=>set(s=>({...s,prompt,attachments:files.length ? files.map(({name,uri})=>({name,uri})) : undefined})),label:action}}
          expertControl={<ExpertChip expertId={draft.expert||''} disabled={busy} onSelect={id=>field('expert',id)} onManage={settings.show}/>}
          modelControl={<SessionControls models={catalog?.all??[]} modelId={draft.model||catalog?.default_model_id} thinking={thinking} disabled={busy} onModelChange={model=>changeModel(model)} onThinkingChange={value=>{const next=thinkingValue(value);if(next!=='on'&&next!=='off')field('effort',next)}} />}
          workspaceControl={<ProjectFolderSelect projects={projects} workspace={project?.cwd||''} disabled={busy} error={null} loading={false} onSelect={p=>field('project',p?.id||'')}/>} />
      </div>
      <div className="schedule-task-row" data-interval={isInterval || undefined} data-ranges={fields || undefined}>
        <label className="composer-card-field schedule-repeat-field"><span>{t('schedule.rule')}</span><Select value={isInterval ? 'interval' : draft.rule} onValueChange={value => {
          if (value === 'interval') set(s=>({...s, rule:'interval:15m', startDate:s.startDate || dateKey(new Date())}))
          else if (value) field('rule',value)
        }}><SelectTrigger aria-label={t('schedule.rule')} className="schedule-select" indicator={<ScheduleChevron />}><SelectValue>{ruleText(isInterval ? 'interval' : draft.rule, i18n.language, t)}</SelectValue></SelectTrigger><SelectContent align="start" alignItemWithTrigger={false} side="top">{[...(intervals ? ['interval'] : []),'daily','weekdays','1','2','3','4','5','6','0'].map(value => <SelectItem key={value} value={value} className="schedule-rule-option">{ruleText(value, i18n.language, t)}</SelectItem>)}</SelectContent></Select></label>
        {isInterval && <div className="composer-card-field schedule-interval-field">
          <label htmlFor="schedule-interval-amount">{t('schedule.intervalLabel')}</label>
          <input id="schedule-interval-amount" type="number" inputMode="numeric" min={1} max={9999} step={1} required value={amount} aria-invalid={invalidInterval} aria-describedby="schedule-interval-origin" onChange={e=>field('rule','interval:'+e.target.value+unit)} />
          <Select value={unit} onValueChange={value=>{if(value==='m'||value==='h')field('rule','interval:'+amount+value)}}>
            <SelectTrigger className="schedule-unit-trigger" aria-label={t('schedule.intervalUnit')} aria-describedby="schedule-unit-value" indicator={<ScheduleChevron />}>
              <SelectValue id="schedule-unit-value">{t(unit==='m'?'schedule.minutes':'schedule.hours')}</SelectValue>
            </SelectTrigger>
            <SelectContent className="schedule-unit-menu" align="start" alignItemWithTrigger={false}>
              <SelectItem value="m">{t('schedule.minutes')}</SelectItem>
              <SelectItem value="h">{t('schedule.hours')}</SelectItem>
            </SelectContent>
          </Select>
        </div>}
        {fields ? <><TimeRangePicker start={draft.clock} end={draft.endClock || ''} allowEnd={timeRanges} onChange={(clock,endClock)=>set(s=>({...s,clock,endClock}))}/>
          <DateRangePicker initiallyOpen={plan.revision > 0 && plan.enabled && plan.next === 0} start={start} earliest={earliest} end={draft.endDate || ''}
          onChange={(from,until)=>set(s=>({...s,startDate:from===start?s.startDate:from,endDate:until || undefined}))}
          label={t('schedule.validDate')} longTerm={t('schedule.validityLong')} prevYear={t('schedule.prevYear')} nextYear={t('schedule.nextYear')} prevMonth={t('schedule.prevMonth')} nextMonth={t('schedule.nextMonth')} /></> :
          <label className="composer-card-field">{t('schedule.time')}<input type="time" required value={draft.clock} onChange={e=>field('clock',e.target.value)} /></label>}
        {isInterval && <small id="schedule-interval-origin">{t('schedule.intervalFrom',{date:draft.startDate,clock:draft.clock})}</small>}
      </div>
      {fields && <div className="schedule-color-row" role="group" aria-label={t('schedule.colorLabel')}>
        <span>{t('schedule.colorLabel')}</span>
        <div className="schedule-swatches">
          {labelColors.map(color => {
            const name = t('schedule.color_' + (color || 'none'))
            return <label key={color} title={name}>
              <input type="radio" name="schedule-label-color" value={color} aria-label={name} checked={(draft.color || '') === color} disabled={busy} onChange={() => field('color', color)} />
              <span data-plan-color={color || undefined} aria-hidden="true" />
            </label>
          })}
        </div>
        {customColors && <div className="schedule-custom-color" data-selected={isCustomLabelColor(draft.color) || undefined}>
          <ColorField label={t('schedule.customColor')} value={isCustomLabelColor(draft.color) ? draft.color : '#4a90e2'} disabled={busy}
            triggerText={isCustomLabelColor(draft.color) ? draft.color.toUpperCase() : '+ ' + t('schedule.customColor')}
            onChange={color => { if (isCustomLabelColor(color)) field('color', color) }} />
        </div>}
      </div>}
      {deleting&&<div className="schedule-confirm" role="group" aria-label={t('schedule.remove')}><span>{t('schedule.confirmDelete')}</span><button type="button" onClick={()=>setDeleting(false)}>{t('schedule.cancel')}</button><button type="button" disabled={busy} onClick={()=>void remove()}>{t('schedule.remove')}</button></div>}
      <div className="schedule-fields schedule-notice-row">
        <label>{t('schedule.notice')}{select('notice',['all','important','none'])}</label>
        <button type="button" aria-controls="plan-options" aria-expanded={more} onClick={()=>setMore(!more)}>{t(more?'schedule.collapseOptions':'schedule.planOptions')}</button>
      </div>
      <div className="schedule-fields schedule-extra" id="plan-options" hidden={!more}>
        <label>{t('schedule.effort')}{select('effort',efforts)}</label>
        <label>{t('schedule.newChat')}<input className="schedule-switch" type="checkbox" role="switch" checked={draft.newChat} onChange={e=>field('newChat',e.target.checked)}/></label>
      </div>
      <p id="schedule-timing-note" className="schedule-note" aria-live="polite">
        {invalidInterval ? t('schedule.intervalInvalid') : checking ? t('schedule.checkingNext') : previewFailed ? <>{t('schedule.previewError')} <button type="button" className="schedule-retry-preview" onClick={()=>retryPreview(n=>n+1)}>{t('schedule.retryPreview')}</button></> : noNext ? t('schedule.noFutureHint') : draft.enabled && typeof preview === 'number' ? t('schedule.next')+'：'+dateText(preview,i18n.language,draft.zone)+' · '+draft.zone : t('schedule.paused')}
      </p>
      {(!validEffort||error)&&<p role="alert">{error||t('schedule.invalidEffort')}</p>}
      <footer>
        {plan.revision>0&&<button type="button" disabled={busy} className="schedule-delete" onClick={()=>setDeleting(true)}>{t('schedule.remove')}</button>}
        <button type="button" onClick={close} disabled={busy}>{t('schedule.cancel')}</button>
        <button type="submit" className="schedule-primary" aria-describedby="schedule-timing-note" disabled={busy||pickingFiles||!validEffort||!hasInput||timingBlocked}>{action}</button>
      </footer>
    </form>
  </DialogContent></Dialog>
}
