import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useSettings } from '@/features/settings/store'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { FileReference, MarkdownFileContext } from '@/shared/markdown/MarkdownFile'
import { CreatedExpertActions } from './CreatedExpertActions'

const expert = 'mcp__desktop_skills__ExpertCreate'
const skill = 'mcp__desktop_skills__SkillCreate'
const search = 'mcp__desktop_skills__expertSearch', legacyFind = 'mcp__desktop_skills__ExpertFind', update = 'mcp__desktop_skills__ExpertWorkflowUpdate'
const isSearch = (name?: string) => name === 'mcp__desktop_skills__ExpertGet' || name === search || name === legacyFind
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export function isCreationCall(call?: ToolCallView): call is ToolCallView {
  return call?.status === 'completed' && ([expert,skill,update].includes(call.name??'') || isSearch(call.name))
}

function receipt(call: ToolCallView, output?: string) {
  if (!isCreationCall(call) || !output) return
  let r: { id?: unknown; name?: unknown; description?: unknown; status?: unknown;revision?:unknown;read_only?:unknown;builtin?:unknown }
  try { r = JSON.parse(output) } catch { return }
  if (!r || typeof r.id !== 'string' || !r.id.trim() || typeof r.name !== 'string' || !r.name.trim()) return
  if (call.name === expert && r.status !== 'created') return
  if (call.name === update && r.status !== 'updated' || isSearch(call.name) && r.read_only !== true && typeof r.revision !== 'string') return
  if (call.name === skill && (!slug.test(r.name) || r.id !== 'draft:' + r.name)) return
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

function ExpertLibraryLink() {
  const { t } = useTranslation()
  const settings = useSettingsDialog()
  return <button className="mt-1 rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:underline" type="button" onClick={() => settings.show('experts')}>{t('session.openExpertList')}</button>
}

// 这是一条创建时的回执，不代表历史草稿依然存在；打开草稿须经过工作区文件校验。
export function CreatedResourceCard({call, sessionId}: {call: ToolCallView; sessionId: string}) {
  const { t } = useTranslation()
  const files = useContext(MarkdownFileContext)
  const [detail, setDetail] = useState<{ session: string; id: string; output: string }>()
  useEffect(() => {
    if (!call.outputTruncated) return
    let active = true
    void fetchToolOutput(sessionId, call.id).then(output => { if (active) setDetail({session: sessionId, id: call.id, output}) }, () => {})
    return () => { active = false }
  }, [sessionId, call.id, call.outputTruncated])
  const result = receipt(call, call.outputTruncated ? (detail?.session === sessionId && detail.id === call.id ? detail.output : undefined) : call.output)
  const listed = useSettings(s => call.name === expert ? s.config?.server.experts.find(item => item.id === result?.id) : undefined)
  if (!result) return null
  const inputDescription = call.name === expert && call.input && typeof call.input === 'object' && 'description' in call.input ? call.input.description : undefined
  const name = listed?.name ?? result.name
  const description = listed?.description ?? (result.description || (typeof inputDescription === 'string' ? inputDescription : ''))
  const label = isSearch(call.name)?'专家详情':call.name===update?'已更新专家工作流':t(result.isSkill ? 'session.createdSkillDraft' : 'session.createdPersonalExpert')
  return <section aria-label={label} data-creation-receipt={result.isSkill ? 'skill' : 'expert'} className="my-2 flex max-w-md flex-col items-start gap-1 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground data-[creation-receipt=expert]:gap-2 data-[creation-receipt=expert]:py-4">
    {result.isSkill ? <><span className="text-xs text-muted-foreground">{label}</span><strong className="break-words text-sm">{result.name}</strong></> : <>
      <ExpertIdentity id={result.id} name={name} />
      {!isSearch(call.name) && <span className="text-xs text-muted-foreground">{label}</span>}
    </>}
    {(description || call.name === expert) && <p className="line-clamp-2 text-sm text-muted-foreground">{description || t('session.noExpertDescription')}</p>}
    {result.isSkill ? files && <FileReference candidate={{path:'skill-drafts/' + result.name + '/SKILL.md'}} inferred>{ref => ref?.status === 'resolved' ? t('session.openSkillDraft') : null}</FileReference> : call.name === expert || isSearch(call.name) ? <CreatedExpertActions key={result.id} id={result.id} name={name} description={description} builtin={result.builtin} /> : <ExpertLibraryLink />}
  </section>
}
