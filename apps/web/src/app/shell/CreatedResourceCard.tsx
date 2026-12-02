import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Badge } from '@monkeyai/ui/components/badge'
import { ResourceRow } from '@/pages/settings/ResourceList'
import { SkillDetails } from '@/pages/settings/SkillDetails'
import { SkillName, skillLabel } from '@/shared/ui/SkillName'
import { resourceBaseName } from '@/features/settings/localized'
import '@/pages/settings/resource-layout.css'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useSettings } from '@/features/settings/store'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { CreatedExpertActions } from './CreatedExpertActions'
import { isCreationCall, scheduleCreate } from '@/features/sessions/CreatedResourceCard'
import { SchedulesPage } from '@/pages/SchedulesPage'
import { ruleText } from '@/features/schedules/rule-text'
import { wallTimeText } from '@/features/schedules/time-text'

const expert = 'mcp__desktop_skills__ExpertCreate'
const skill = 'mcp__desktop_skills__SkillCreate'
const search = 'mcp__desktop_skills__expertSearch', legacyFind = 'mcp__desktop_skills__ExpertFind', update = 'mcp__desktop_skills__ExpertWorkflowUpdate'
const isSearch = (name?: string) => name === 'mcp__desktop_skills__ExpertGet' || name === search || name === legacyFind
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/


function receipt(call: ToolCallView, output?: string) {
  if (!isCreationCall(call) || !output) return
  let r: { id?: unknown; name?: unknown; description?: unknown; status?: unknown;revision?:unknown;read_only?:unknown;builtin?:unknown }
  try { r = JSON.parse(output) } catch { return }
  if (!r || typeof r.id !== 'string' || !r.id.trim() || typeof r.name !== 'string' || !r.name.trim()) return
  if (call.name === expert && r.status !== 'created') return
  if (call.name === update && r.status !== 'updated' || isSearch(call.name) && r.read_only !== true && typeof r.revision !== 'string') return
  if (call.name === skill && (r.status !== 'installed' || !slug.test(r.name) || !/^account:[0-9a-f-]{36}$/i.test(r.id))) return
  return { id:r.id,builtin:isSearch(call.name) && r.builtin === true,revision:typeof r.revision==='string'?r.revision:undefined, name: r.name, description: typeof r.description === 'string' ? r.description.slice(0, 240) : '', isSkill: call.name === skill }
}

function ExpertIdentity({ id, name }: { id: string; name: string }) {
  const avatarPath = useSettings(s => s.config?.server.experts.find(e => e.id === id)?.avatar_path)
  return <header className="flex w-full min-w-0 items-center gap-2.5">
    <span aria-hidden="true" className="size-8 shrink-0 overflow-hidden rounded-lg">
      <ResourceAvatar kind="expert" id={id} path={avatarPath} className="size-full object-cover"
        fallback={<ExpertAvatarFallback id={id} className="size-full" />} />
    </span>
    <strong className="min-w-0 break-words text-sm font-medium">{name}</strong>
  </header>
}


function receiptTiming(plan: {rule: string; clock?: string; startDate?: string; endDate?: string}, language: string, t: Parameters<typeof ruleText>[2]) {
  const singleDay = plan.startDate && plan.startDate === plan.endDate
  const interval = plan.rule.startsWith('interval:')
  const frequency = ruleText(singleDay && !interval ? 'once' : plan.rule, language, t)
  const clock = typeof plan.clock === 'string' && !plan.rule.startsWith('cron:') && wallTimeText(plan.clock, language, singleDay || interval ? plan.startDate : undefined)
  return [frequency, interval && clock ? t('schedule.dayFrom', {time: clock}) : clock].filter(Boolean).join(' · ')
}

function ScheduleReceipt({output}: {output?: string}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  if (!output) return null
  let plan
  try { plan = JSON.parse(output) } catch { return null }
  if (!plan || typeof plan.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(plan.id) || typeof plan.name !== 'string' || !plan.name.trim() || typeof plan.rule !== 'string') return null
  return <section data-creation-receipt="schedule" className="my-2 flex max-w-lg flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground">
    <span className="text-xs text-muted-foreground">{t('schedule.title')}</span>
    <strong dir="auto" className="break-words text-sm">{plan.name}</strong>
    {plan.enabled === false && <span className="text-xs text-muted-foreground">{t('schedule.pausedAtCreation')}</span>}
    {typeof plan.prompt === 'string' && plan.prompt !== plan.name && <span dir="auto" className="line-clamp-2 break-words text-sm text-muted-foreground">{plan.prompt}</span>}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs"><span className="text-muted-foreground">{[receiptTiming(plan, i18n.language, t), plan.zone].filter(Boolean).join(' · ')}</span>
      <button type="button" aria-haspopup="dialog" className="rounded-md border border-border px-3 py-1 hover:bg-muted" aria-label={t('schedule.viewReceipt') + ' · ' + plan.name} onClick={() => setOpen(true)}>{t('schedule.viewReceipt')}</button>
      {open && <SchedulesPage chatDetail={{id:plan.id, close:() => setOpen(false)}}/>}
    </div>
  </section>
}

function ExpertLibraryLink() {
  const { t } = useTranslation()
  const settings = useSettingsDialog()
  return <button className="mt-1 rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:underline" type="button" onClick={() => settings.show('experts')}>{t('session.openExpertList')}</button>
}

// 卡片记录创建时的结果，不代表技能现在仍然存在。
function InstalledSkillCard({id, name, description}: {id:string; name:string; description:string}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const listed = useSettings(s => s.config?.server.skills.find(item => item.id === id))
  const skill = listed ?? {id, name, description, tags:[]}
  const command = listed ? resourceBaseName(listed) : name
  return <>
    <ul className="my-2 w-full max-w-md list-none p-0" aria-label={t('session.installedSkill')}>
      <ResourceRow data-creation-receipt="skill" icon={BookOpen01Icon} name={skillLabel(command, skill.name)}
        nameContent={<SkillName command={command} name={skill.name} primary="name" />} description={skill.description}
        user={listed?.user} badges={skill.tags.map(tag => <Badge key={tag.id} variant="secondary">{tag.name}</Badge>)}
        toggle={<Button type="button" size="xs" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>{t('session.viewSkill')}</Button>} />
    </ul>
    {open && <SkillDetails skill={skill} command={command} showTags onClose={() => setOpen(false)} />}
  </>
}

export function CreatedResourceCard({call, sessionId}: {call: ToolCallView; sessionId: string}) {
  const { t } = useTranslation()
  const [detail, setDetail] = useState<{ session: string; id: string; output: string }>()
  useEffect(() => {
    if (!call.outputTruncated) return
    let active = true
    void fetchToolOutput(sessionId, call.id).then(output => { if (active) setDetail({session: sessionId, id: call.id, output}) }, () => {})
    return () => { active = false }
  }, [sessionId, call.id, call.outputTruncated])
  const output = call.outputTruncated ? (detail?.session === sessionId && detail.id === call.id ? detail.output : undefined) : call.output
  const result = call.name === scheduleCreate ? undefined : receipt(call, output)
  const listed = useSettings(s => call.name === expert ? s.config?.server.experts.find(item => item.id === result?.id) : undefined)
  if (call.name === scheduleCreate && isCreationCall(call)) return <ScheduleReceipt output={output} />
  if (!result) return null
  if (result.isSkill) return <InstalledSkillCard key={result.id} id={result.id.slice('account:'.length)} name={result.name} description={result.description} />
  const inputDescription = call.name === expert && call.input && typeof call.input === 'object' && 'description' in call.input ? call.input.description : undefined
  const name = listed?.name ?? result.name
  const description = listed?.description ?? (result.description || (typeof inputDescription === 'string' ? inputDescription : ''))
  const label = isSearch(call.name)?'专家详情':call.name===update?'已更新专家工作流':t('session.createdPersonalExpert')
  return <section aria-label={label} data-creation-receipt="expert" className="my-2 flex max-w-md flex-col items-start gap-2 rounded-xl border border-border bg-card px-4 py-4 text-card-foreground">
      <ExpertIdentity id={result.id} name={name} />
      {!isSearch(call.name) && <span className="text-xs text-muted-foreground">{label}</span>}
    {(description || call.name === expert) && <p className="line-clamp-2 text-sm text-muted-foreground">{description || t('session.noExpertDescription')}</p>}
    {call.name === expert || isSearch(call.name) ? <CreatedExpertActions key={result.id} id={result.id} name={name} description={description} builtin={result.builtin} /> : <ExpertLibraryLink />}
  </section>
}
