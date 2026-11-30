import type { SessionFileChange } from '@monkeyai/protocol'
import { workspaceRelativePath } from '@/shared/workspace-path'

export function draftPackages(files: SessionFileChange[], cwd:string) {
  const dirs = new Map<string, {name:string; dir:string; skill?:SessionFileChange; flow?:SessionFileChange}>()
  for(const f of files){const path=workspaceRelativePath(f.path,cwd);const m=path?.match(/^(skill-drafts\/([a-zA-Z0-9][\w-]{0,63}))\/(SKILL\.md|workflow\.json)$/);if(!m)continue
    const d=dirs.get(m[1])??{name:m[2],dir:m[1]};const field=m[3]==='SKILL.md'?'skill':'flow'; d[field]=f.operation==='deleted'?undefined:f;dirs.set(d.dir,d)
  }
  return [...dirs.values()].filter(d=>d.skill || d.flow)
}
export const authorBrief='使用技能管理工具：先查找同名项，区分草稿和账号技能；创建时用 SkillCreate 保存工作区草稿，不上传、不安装。多步流程附完整的 OMA v2 workflow，分支指向已有步骤或终点。修改时先用 SkillFind 读取指定项和修订号，再用 SkillUpdate。查询不运行技能。删除整项只用 SkillDelete 让用户确认，不能用普通文件工具替代。'
