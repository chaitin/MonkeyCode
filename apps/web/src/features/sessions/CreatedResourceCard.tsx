import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolCallView } from '@/entities/tool-call/types'
import { fetchToolOutput } from '@/entities/tool-call/output'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { FileReference, MarkdownFileContext } from '@/shared/markdown/MarkdownFile'

const expert = 'mcp__desktop_skills__ExpertCreate'
const skill = 'mcp__desktop_skills__SkillCreate'
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export function isCreationCall(call?: ToolCallView): call is ToolCallView {
  return call?.status === 'completed' && (call.name === expert || call.name === skill)
}

function receipt(call: ToolCallView, output?: string) {
  if (!isCreationCall(call) || !output) return
  let r: { id?: unknown; name?: unknown; description?: unknown; status?: unknown }
  try { r = JSON.parse(output) } catch { return }
  if (!r || typeof r.id !== 'string' || !r.id.trim() || typeof r.name !== 'string' || !r.name.trim()) return
  if (call.name === expert && r.status !== 'created') return
  if (call.name === skill && (!slug.test(r.name) || r.id !== 'draft:' + r.name)) return
  return { name: r.name, description: typeof r.description === 'string' ? r.description.slice(0, 240) : '', isSkill: call.name === skill }
}

function ExpertLibraryLink() {
  const { t } = useTranslation()
  const settings = useSettingsDialog()
  return <button className="text-xs font-medium text-primary hover:underline" type="button" onClick={() => settings.show('experts')}>{t('session.openExpertList')}</button>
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
  if (!result) return null
  const label = t(result.isSkill ? 'session.createdSkillDraft' : 'session.createdPersonalExpert')
  return <section aria-label={label} data-creation-receipt={result.isSkill ? 'skill' : 'expert'} className="my-2 flex max-w-md flex-col items-start gap-1 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground">
    <span className="text-xs text-muted-foreground">{label}</span>
    <strong className="break-words text-sm">{result.name}</strong>
    {result.description && <p className="line-clamp-2 text-sm text-muted-foreground">{result.description}</p>}
    {result.isSkill ? files && <FileReference candidate={{path:'skill-drafts/' + result.name + '/SKILL.md'}} inferred>{ref => ref?.status === 'resolved' ? t('session.openSkillDraft') : null}</FileReference> : <ExpertLibraryLink />}
  </section>
}
