import type { SessionFileChange } from '@monkeyai/protocol'
import { workspaceRelativePath } from '@/shared/workspace-path'

export function draftPackages(files: SessionFileChange[], cwd:string) {
  const dirs = new Map<string, {name:string; dir:string; skill?:SessionFileChange; flow?:SessionFileChange}>()
  for(const f of files){const path=workspaceRelativePath(f.path,cwd);const m=path?.match(/^(skill-drafts\/([a-zA-Z0-9][\w-]{0,63}))\/(SKILL\.md|workflow\.json)$/);if(!m)continue
    const d=dirs.get(m[1])??{name:m[2],dir:m[1]};const field=m[3]==='SKILL.md'?'skill':'flow'; d[field]=f.operation==='deleted'?undefined:f;dirs.set(d.dir,d)
  }
  return [...dirs.values()].filter(d=>d.skill || d.flow)
}
