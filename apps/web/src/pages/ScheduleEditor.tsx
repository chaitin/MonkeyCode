/**
 * [INPUT]: 依赖本地数字归一、计划草稿、执行设备能力、计划时区的日期键、时间预览和保存请求。
 * [OUTPUT]: 提供创建与修订表单。复制时携带源修订，缺少模型目录时保留原思考档位。
 * [POS]: 工作台编辑入口，保存时提交用户保留的附件引用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@monkeyai/ui/components/dialog'
import { normalizeDecimalDigits } from '@/shared/i18n/numeric-input'
import { DateRangePicker, StartTimePicker } from './ScheduleRanges'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { isChatModel, THINKING_EFFORTS } from '@monkeyai/protocol/models'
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
import { thinkingFromValue, thinkingValue, type ThinkingChoice } from '@/features/sessions/thinking'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { scheduleDayKey, wallTimeText } from '@/features/schedules/time-text'
import { ScheduleChevron } from './ScheduleChevron'
import './home.css'
import { scheduleRequest, scheduleWriteError, dateText, type Plan } from '@/features/schedules/data'
import { isCustomLabelColor, presetLabelColors } from '@/features/schedules/label-color'
import { ColorField } from '@/shared/ui/ColorField'
import { cronPreset, presetCron, ruleText } from '@/features/schedules/rule-text'

const labelColors = ['', ...presetLabelColors] as const

function validInstant(at: number | undefined): at is number {
  return typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= 253402300799999
}

function localInput(at:number) {
  const d=new Date(at)
  return new Date(at-d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}

export function ScheduleEditor({
  plan, copyFrom, deviceName,
  close,
  saved, fields = false, customColors = false, attachmentsEnabled = false, intervals = false, mediaModelsEnabled = false,
}: {
  plan: Plan
  deviceName?: string
  copyFrom?: Pick<Plan, 'id' | 'revision'>
  close: () => void
  fields?: boolean
  customColors?: boolean
  attachmentsEnabled?: boolean
  intervals?: boolean
  mediaModelsEnabled?: boolean
  saved: () => void
}) {
  const { t, i18n } = useTranslation(), settings = useSettingsDialog(),
    [draft, set] = useState<Plan>(() => {
      if (fields && plan.rule === 'once' && validInstant(plan.at)) {
        const day = scheduleDayKey(plan.at, plan.zone)
        const clock = new Intl.DateTimeFormat('en-GB', {timeZone:plan.zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).format(plan.at)
        return {...plan, rule:'daily', clock, startDate:day, endDate:day, expiresAt:undefined}
      }
      return {...plan, startDate:plan.startDate || (plan.revision ? undefined : scheduleDayKey(Date.now(), plan.zone))}
    }),
    [resources, setResources] = useState<ResourcePreferenceChange[]>(() => {
      try { return plan.resources ? JSON.parse(plan.resources) : [] } catch { return [] }
    }),
    [pickingFiles,setPickingFiles] = useState(false),
    [busy, setBusy] = useState(false),
    lock = useRef(false),
    [error, setError] = useState(''),
    [attempt, retryPreview] = useState(0),
    [editingCustom,setEditingCustom]=useState(false),
    [result, setResult] = useState<{key: string; next: number | 'error'} | null>(null)
  const endClock = draft.originSession ? draft.endClock : undefined
  const previewKey = JSON.stringify([draft.rule, draft.zone, draft.clock, endClock, draft.at, draft.expiresAt, fields && draft.startDate, fields && draft.endDate, draft.enabled, attempt])
  const simple=cronPreset(draft.rule), cron=draft.rule.startsWith('cron:')
  const adaptive=draft.rule==='adaptive' && Boolean(draft.originSession) && !draft.newChat
  const instant=(draft.rule==='once' || adaptive) && validInstant(draft.at)
  // 旧任务可能精确到毫秒。仅改名称等非时间字段时，不挪动原执行时刻。
  const legacyInstant=plan.rule==='once' && draft.rule==='daily' && draft.at!==undefined
  const pinned=Boolean(draft.originSession && !draft.newChat)
  const custom=cron && (!simple || editingCustom)
  const displayClock=simple?.clock??draft.clock
  const expiration=draft.expiresAt ? scheduleDayKey(draft.expiresAt, draft.zone) : ''
  const visibleEnd=draft.endDate && expiration ? (draft.endDate<expiration?draft.endDate:expiration) : draft.endDate || expiration
  const isInterval = draft.rule.startsWith('interval:')
  const selectedRule=isInterval?'interval':custom?'custom':simple?.preset??draft.rule
  const amount = isInterval ? draft.rule.slice(9,-1) : '15'
  const unit = draft.rule.endsWith('h') ? 'h' : 'm'
  const unknownRule = !instant && !cron && !isInterval && !/^(daily|weekdays|[0-6])$/.test(draft.rule)
  const invalidInterval = isInterval && !/^interval:[1-9][0-9]{0,3}[mh]$/.test(draft.rule)
  const preview = result?.key === previewKey ? result.next : null
  const checking = draft.enabled && (preview === null || (typeof preview === 'number' && preview > 0 && preview <= Date.now()))
  const previewFailed = draft.enabled && preview === 'error'
  const noNext = draft.enabled && typeof preview === 'number' && preview <= 0
  const timingBlocked = unknownRule || invalidInterval || checking || previewFailed || noNext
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
  const thinking = model && draft.effort !== 'default' ? thinkingFromValue(draft.effort as ThinkingChoice) : null
  const efforts = effortsFor(draft.model)
  const validEffort = pinned || draft.effort === 'default' || THINKING_EFFORTS.some(effort => effort === draft.effort)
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
    if (plan.displayZone && plan.enabled && draft.enabled && plan.next > requestedAt && draft.rule === plan.rule && draft.clock === plan.clock && draft.zone === plan.zone && draft.at === plan.at && draft.expiresAt === plan.expiresAt && draft.startDate === plan.startDate && draft.endDate === plan.endDate && endClock === plan.endClock) {
      // 换时区后的第一期可能不落在新钟点。只改名称等字段时，预览必须与已排定的下一期一致。
      setResult({key:previewKey,next:plan.next})
    } else if ((instant || legacyInstant) && draft.enabled) setResult({key:previewKey,next:draft.at && draft.at>requestedAt?draft.at:0})
    else if (draft.clock && draft.enabled && !unknownRule && !invalidInterval)
      void scheduleRequest<number>('preview', {
        rule: draft.rule,
        zone: draft.zone,
        clock: draft.clock,
        ...(endClock ? {endClock} : {}),
        ...(fields ? {startDate:draft.startDate, endDate:draft.endDate} : {}),
      }).then(
        (n) => {
          if (active) setResult({key: previewKey, next: Number.isFinite(n) && (n <= 0 || n > requestedAt) ? draft.expiresAt && n>draft.expiresAt ? 0 : n : 'error'})
        },
        () => {
          if (active) setResult({key: previewKey, next: 'error'})
        },
      )
    return () => {
      active = false
    }
  }, [plan, draft.clock, draft.rule, draft.zone, draft.enabled, draft.startDate, draft.endDate, draft.at,draft.expiresAt,instant,legacyInstant,endClock,fields, previewKey, invalidInterval, unknownRule])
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
  const hasInput = Boolean(draft.prompt.trim() || draft.attachments?.length)
  const displayZone = plan.displayZone || (instant ? Intl.DateTimeFormat().resolvedOptions().timeZone : draft.zone)
  const today = scheduleDayKey(Date.now(), displayZone), start = draft.startDate || today
  const earliest = plan.revision && start < today ? start : today
  // 一次性和自动跟进保存的是绝对时刻，沿用设备当地时间编辑；仅在用户改值时重算。
  const instantLocal = instant && draft.at ? localInput(draft.at) : ''
  const instantDay = instantLocal.slice(0,10) || today, instantClock = instantLocal.slice(11) || displayClock
  const setInstant = (day:string, clock:string) => {
    if (day+'T'+clock !== instantLocal) set(s=>({...s,at:new Date(day+'T'+clock).getTime()}))
  }
  const setClock=(clock:string)=>set(s=>({...s,clock,at:clock===s.clock?s.at:undefined,rule:simple?presetCron(simple.preset,clock):s.rule}))
  function chooseRule(value:string) {
    if (!value || (!unknownRule && value===selectedRule)) return
    setEditingCustom(value==='custom')
    const clock = instant ? instantClock : displayClock || '09:00'
    set(s=>({...s,at:undefined,rule:value==='custom'?(cron?s.rule:presetCron(s.rule,clock)):value==='interval'?'interval:15m':cron?presetCron(value,clock):value,
      clock,startDate:value==='interval'?(s.startDate || today):s.startDate,
      ...(s.rule==='once' && fields ? {startDate:start, endDate:start, expiresAt:undefined} : {})}))
  }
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
      const { id, enabled, revision, displayZone: _displayZone, startDate, endDate, endClock, color, resources: savedResources, ...spec } = draft
      await scheduleRequest('save', {
        id,
        enabled,
        revision,
        ...(copyFrom && draft.attachments?.some(f => f.uri.startsWith('schedule-attachment:')) ? {copyFrom} : {}),
        spec: {
          ...spec,
          ...(draft.originSession && endClock ? {endClock} : {}),
          ...(fields ? {startDate, endDate, color} : {}),
          ...(legacyInstant ? {rule:plan.rule, clock:plan.clock, startDate:plan.startDate, endDate:plan.endDate, expiresAt:plan.expiresAt} : {}),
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
      else setError(reason)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const action=t(plan.revision?'schedule.save':'schedule.create')
  const changeModel=(model:string)=>field('model', model)
  return <Dialog open onOpenChange={v=>{if(!v&&!busy)close()}}><DialogContent className="schedule-editor" data-composer-region closeLabel={t('schedule.cancel')} style={{width:'min(946px, calc(100vw - 24px))',maxWidth:'min(946px, calc(100vw - 24px))'}}>
    <DialogTitle>{t(plan.revision?'schedule.editPlan':'schedule.createPlan')}{plan.originSession && ' · '+t('schedule.fromChat')}</DialogTitle>
    {deviceName && <p className="text-sm text-muted-foreground break-words">{t('settings.devices.executionDevice')} · <bdi>{deviceName}</bdi></p>}
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      <input className="schedule-task-title composer-card-field" maxLength={48} value={draft.name??''} placeholder={t('schedule.nameHint')} aria-label={t('schedule.shortName')} onChange={e=>field('name',e.target.value)}/>
      <div className="new-session-entry schedule-prompt-entry" onKeyDown={e=>{if(e.key==='Escape' && e.defaultPrevented) e.stopPropagation()}}>
        <ConversationComposer newSession permissionPreset mode="bypassPermissions" onModeChange={()=>{}} draftKey={'plan:'+plan.id}
          disabled={busy||!validEffort||checking||previewFailed} onSubmit={async()=>{await save()}}
          placeholder={t('schedule.placeholder')} searchFiles={cwd?(query,signal)=>searchWorkspaceFiles({cwd},query,signal):undefined}
          skillCommands={pinned?[]:skills} resourceCount={total} skillsLoading={!config} onPrepareSkill={pinned?undefined:prepareSkill}
          capabilityControl={(close,useSkill)=><ConversationCapabilities expertId={draft.expert||''} disabled={busy||pinned} onManage={settings.show} onCloseMenu={close} onUseSkill={useSkill} draft={{changes:resources,onChange:changeResource,onExpertChange:id=>field('expert',id)}} />}
          planEditor={{initialText:plan.prompt,initialFiles:plan.attachments,attachmentsEnabled,onPickingChange:setPickingFiles,onText:(prompt,files)=>set(s=>({...s,prompt,attachments:files.length ? files.map(({name,uri})=>({name,uri})) : undefined})),label:action}}
          expertControl={<ExpertChip expertId={draft.expert||''} disabled={busy||pinned} onSelect={id=>field('expert',id)} onManage={settings.show}/>}
          modelControl={<SessionControls models={catalog?.all??[]} modelId={draft.model||catalog?.default_model_id} thinking={thinking} planEfforts={efforts} disabled={busy||pinned}
            media={mediaModelsEnabled ? {
              value: { image: draft.mediaModels?.image || catalog?.default_image_model_id || undefined, video: draft.mediaModels?.video || catalog?.default_video_model_id || undefined },
              onChange: patch => set(s => ({ ...s, mediaModels: { ...s.mediaModels, ...patch } })),
            } : undefined}
            onModelChange={changeModel} onThinkingChange={value => {
              const next = value ? thinkingValue(value) : 'default'
              if (efforts.includes(next)) field('effort', next)
            }} />}
          workspaceControl={<ProjectFolderSelect projects={projects} workspace={project?.cwd||''} disabled={busy||pinned} error={null} loading={false} onSelect={p=>field('project',p?.id||'')}/>} />
      </div>
      {adaptive ? <div className="schedule-destination">
        <span>{t('schedule.automaticDestination')}</span>
        <span>{t('schedule.originalChat')}</span>
      </div> : <div className="schedule-task-row schedule-destination-row">
        <label className="composer-card-field schedule-repeat-field">
          <span>{t('schedule.automaticDestination')}</span>
          <Select value={draft.newChat?'new':'original'} disabled={busy} onValueChange={value=>{if(value==='original'||value==='new')field('newChat',value==='new')}}>
            <SelectTrigger aria-label={t('schedule.automaticDestination')} className="schedule-select" indicator={<ScheduleChevron/>}>
              <SelectValue>{t(draft.newChat?'schedule.freshChat':'schedule.originalChat')}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} style={{width:'max-content', minWidth:'var(--anchor-width)'}}>
              <SelectItem className="pr-10" value="new">{t('schedule.freshChat')}</SelectItem>
              <SelectItem className="pr-10" value="original">{t('schedule.originalChat')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
      </div>}
      <div className="schedule-task-row" data-interval={isInterval || undefined} data-ranges={fields || instant || undefined}>
        <label className="composer-card-field schedule-repeat-field"><span>{t('schedule.rule')}</span><Select value={selectedRule} disabled={busy || (adaptive && instant)} onValueChange={value=>value&&chooseRule(value)}><SelectTrigger aria-label={t('schedule.rule')} className="schedule-select" indicator={<ScheduleChevron />}><SelectValue>{unknownRule ? t('schedule.chooseRule') : ruleText(selectedRule,i18n.language,t)}</SelectValue></SelectTrigger><SelectContent align="start" alignItemWithTrigger={false} side="top">{[...(adaptive && instant?['adaptive']:[]),...(intervals ? ['interval'] : []),'daily','weekdays','1','2','3','4','5','6','0',...(cron?['custom']:[])].map(value => <SelectItem key={value} value={value} className="schedule-rule-option">{ruleText(value, i18n.language, t)}</SelectItem>)}</SelectContent></Select></label>
        {isInterval && <div className="composer-card-field schedule-interval-field">
          <label htmlFor="schedule-interval-amount">{t('schedule.intervalLabel')}</label>
          <input id="schedule-interval-amount" type="text" role="spinbutton" inputMode="numeric" required
            aria-valuemin={1} aria-valuemax={9999} aria-valuenow={invalidInterval ? undefined : Number(amount)}
            value={invalidInterval ? amount : Number(amount).toLocaleString(i18n.language, { useGrouping: false })}
            aria-invalid={invalidInterval} aria-describedby={invalidInterval ? 'schedule-timing-note' : draft.startDate ? 'schedule-interval-origin' : undefined}
            onChange={event => field('rule', 'interval:' + normalizeDecimalDigits(event.target.value) + unit)}
            onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              const next = invalidInterval ? 1 : Number(amount) + (event.key === 'ArrowUp' ? 1 : -1)
              field('rule', 'interval:' + Math.max(1, Math.min(9999, next)) + unit)
            }} />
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
        {instant ? <StartTimePicker start={instantClock} onChange={clock=>setInstant(instantDay,clock)}/> : custom ?
          <label className="composer-card-field">{t('schedule.customRule')}<input required maxLength={256} aria-label={t('schedule.cronRule')} value={draft.rule.slice(5)} onChange={e=>{setEditingCustom(true);field('rule','cron:'+e.target.value)}}/></label> : fields ? <StartTimePicker start={displayClock} onChange={setClock}/> :
          <label className="composer-card-field">{t('schedule.time')}<input type="time" required value={displayClock} onChange={e=>setClock(e.target.value)} /></label>}
        {(instant || fields) && <DateRangePicker singleDay={instant} initiallyOpen={!instant && plan.revision > 0 && plan.enabled && plan.next === 0}
          start={instant ? instantDay : start} earliest={instant ? (instantDay<today?instantDay:today) : earliest} end={instant ? '' : visibleEnd || ''}
          onChange={(from,until)=>instant ? setInstant(from,instantClock) : set(s=>({...s,at:undefined,startDate:from===start?s.startDate:from,...(until!==(visibleEnd||'')?{endDate:until || undefined,expiresAt:undefined}:{})}))}
          label={t(instant?'schedule.date':'schedule.validDate')} longTerm={t('schedule.validityLong')} prevYear={t('schedule.prevYear')} nextYear={t('schedule.nextYear')} prevMonth={t('schedule.prevMonth')} nextMonth={t('schedule.nextMonth')} />}
        {isInterval && draft.startDate && <small id="schedule-interval-origin">{t('schedule.intervalFrom', { start: wallTimeText(draft.clock, i18n.language, draft.startDate) })}</small>}
        {endClock && <label className="composer-card-field">{t('schedule.endTime')}<input type="time" value={endClock} onChange={e=>field('endClock',e.target.value)}/></label>}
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
      <p id="schedule-timing-note" className="schedule-note" aria-live="polite">
        {unknownRule ? t('schedule.replaceUnknownRule') : invalidInterval ? t('schedule.intervalInvalid') : checking ? t('schedule.checkingNext') : previewFailed ? <>{t('schedule.previewError')} <button type="button" className="schedule-retry-preview" onClick={()=>retryPreview(n=>n+1)}>{t('schedule.retryPreview')}</button></> : noNext ? t(instant?'schedule.futureInstantHint':'schedule.noFutureHint') : draft.enabled && typeof preview === 'number' ? t('schedule.nextTime', {time: dateText(preview,i18n.language,displayZone)}) : t('schedule.paused')}
        {displayZone && <> · <span>{t('schedule.timeZone')} <bdi>{displayZone}</bdi></span></>}
      </p>
      {(!validEffort||error)&&<p role="alert">{t(error || 'schedule.invalidEffort')}</p>}
      <footer>
        <button type="button" onClick={close} disabled={busy}>{t('schedule.cancel')}</button>
        <button type="submit" className="schedule-primary" aria-describedby="schedule-timing-note" disabled={busy||pickingFiles||!validEffort||!hasInput||timingBlocked}>{action}</button>
      </footer>
    </form>
  </DialogContent></Dialog>
}
