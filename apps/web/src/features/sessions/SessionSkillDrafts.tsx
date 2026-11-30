import { useEffect, useMemo } from 'react'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { windowTarget } from '@/services/host'
import { workspaceAbsolutePath, workspaceRelativePath } from '@/shared/workspace-path'
import { draftPackages } from './skill-workflow'
import { syncDraftLinks } from './skill-draft-links'

type Draft=ReturnType<typeof draftPackages>[number]
export function SessionSkillDrafts({session,account,cwd,files,onPrompt,onImport}:{session:string;account:string;cwd:string;files:SessionFileChange[];onPrompt:(s:string)=>void;onImport:(path:string)=>void}){
  const packs=useMemo(()=>draftPackages(files,cwd),[files,cwd]); const local=windowTarget()?.transport!=='relay'
  useEffect(()=>{if(local&&account){const removed=files.filter(f=>f.operation==='deleted').map(f=>workspaceRelativePath(f.path,cwd)??'').filter(p=>p.endsWith('/SKILL.md')).map(p=>p.slice(0,-8));syncDraftLinks(account,session,packs.filter(p=>p.skill).map(p=>({session,name:p.name,dir:p.dir})),removed)}},[account,local,session,packs,files,cwd]);
  if(!packs.length)return null
  return <div className="my-2 grid gap-2">{packs.map(p=><DraftCard key={JSON.stringify([account,session,p.dir,p.skill?.toolCallId,p.flow?.toolCallId,p.flow?.messageId])} pack={p} session={session} onPrompt={onPrompt} onImport={local&&cwd&&p.skill?()=>onImport(workspaceAbsolutePath(p.dir,cwd)):undefined}/>)}</div>
}
function DraftCard({pack:p,onPrompt,onImport}:{pack:Draft;session:string;onPrompt:(s:string)=>void;onImport?():void}){
  const edit=(what:string)=>onPrompt('针对工作区技能草稿 '+p.dir+'，编辑范围：'+what+'。先读取当前文件；只改上述范围，不修改其他技能。我的要求：')
  return <section className="rounded-xl border p-3"><span className="text-xs text-muted-foreground">工作区技能草稿</span><h3>{p.name}</h3>
  <div className="flex flex-wrap gap-2"><Button size="xs" variant="ghost" onClick={()=>edit('SKILL.md 中的技能说明')}>编辑技能说明</Button>{onImport&&<Button size="xs" variant="ghost" onClick={onImport}>导入到个人账号…</Button>}</div></section>
}
