import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useState } from 'react'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { windowTarget } from '@/services/host'
import { workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'
import { draftPackages } from './skill-workflow'
import { reconcileDraft } from './skill-draft-links'
import { clientFileReferences } from '@/services/acp/file-references'

type Draft=ReturnType<typeof draftPackages>[number]
export function SessionSkillDrafts({session,account,cwd,files,onPrompt,onImport}:{session:string;account:string;cwd:string;files:SessionFileChange[];onPrompt:(s:string)=>void;onImport:(path:string)=>void}){
  const packs=useMemo(()=>draftPackages(files,cwd),[files,cwd]); const local=windowTarget()?.transport!=='relay'
  const [presence, setPresence] = useState<Map<string, boolean | undefined>>(new Map())
  useEffect(() => {
    if (!local || !account || !cwd) return
    // 仅改过 workflow.json 的历史也会产生卡片；核对同目录的 SKILL.md，但不接管创建会话的入口。
    const candidates = new Map(packs.map(p => [p.dir, Boolean(p.skill)] as const))
    for (const file of files) {
      const path = workspaceRelativePath(file.path, cwd)
      const suffix = '/SKILL.md'
      if (path?.startsWith('skill-drafts/') && path.endsWith(suffix)) candidates.set(path.slice(0, -suffix.length), file.operation !== 'deleted')
    }
    const checks = new AbortController()
    void Promise.all(Array.from(candidates, async ([dir, canLink]) => {
      const present = await reconcileDraft(account, cwd, session, dir, canLink,
        (id, path, refresh) => clientFileReferences.resolveCurrent(id, path, refresh), checks.signal)
      return [dir, present] as const
    })).then(results => {
      if (!checks.signal.aborted && results.length) setPresence(previous => {
        const next = new Map(previous)
        for (const [dir, present] of results) if (present !== undefined || !next.has(dir)) next.set(dir, present)
        return next
      })
    })
    return () => checks.abort()
  }, [account, local, session, files, cwd, packs])
  const visible = packs.filter(p => presence.get(p.dir) !== false && (p.skill || !local || !account || !cwd || presence.has(p.dir)))
  if (!visible.length) return null
  return <div className="my-2 grid gap-2">{visible.map(p=><DraftCard key={JSON.stringify([account,session,p.dir,p.skill?.toolCallId,p.flow?.toolCallId,p.flow?.messageId])} pack={p} session={session} onPrompt={onPrompt} onImport={local&&cwd&&p.skill?()=>onImport(workspaceAbsolutePath(p.dir,cwd)):undefined}/>)}</div>
}
function DraftCard({pack:p,onPrompt,onImport}:{pack:Draft;session:string;onPrompt:(s:string)=>void;onImport?():void}){
  const { t } = useTranslation()
  return <section className="rounded-xl border p-3"><span className="text-xs text-muted-foreground">{t('skillDraft.title')}</span><h3>{p.name}</h3>
  <div className="flex flex-wrap gap-2"><Button size="xs" variant="ghost" onClick={()=>onPrompt(t('skillDraft.editPrompt', { path: p.dir }))}>{t('skillDraft.edit')}</Button>{onImport&&<Button size="xs" variant="ghost" onClick={onImport}>{t('skillDraft.import')}</Button>}</div></section>
}
