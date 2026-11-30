/**
 * [INPUT]: 依赖会话摘要、项目目录及项目任务排序规则。
 * [OUTPUT]: 定时任务会话单独分组；置顶与归档优先，项目开合不重新扫描或排序历史任务。
 * [POS]: AppSidebar 的轻量列表投影；不读取会话正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo } from 'react'
import type { Project } from '@monkeyai/protocol'
import type { SessionSummary } from '@/features/sessions/types'
import { byRecent, groupSessions, projectTasks, splitByProject } from '@/features/sessions/session-groups'

type ListProject = Pick<Project, 'id' | 'name' | 'cwd' | 'sort'>

export function useSidebarSessionGroups(sessions: SessionSummary[], projects: Project[], hasScheduleHistory = true) {
  // 展开状态不属于分组输入；保存回执替换项目对象也不应让全部历史任务重新排序。
  const key = JSON.stringify(projects.map(({ id, name, cwd, sort }) => ({ id, name, cwd, sort })))
  const directories = useMemo(() => JSON.parse(key) as ListProject[], [key])
  return useMemo(() => {
    const buckets = new Map(directories.map(project => [project.id, [] as SessionSummary[]]))
    const scheduled: SessionSummary[] = []
    const visible = sessions.filter(s => {
      if (!hasScheduleHistory || s.pinned || s.archivedAt) return true
      if (s.previousScheduleSession) return false
      if (!s.scheduledSession) return true
      if (!s.parent) scheduled.push(s)
      return false
    })
    for (const session of visible) buckets.get(session.projectId ?? '')?.push(session)
    const groups = groupSessions(visible, session => buckets.has(session.projectId ?? ''))
    const tasks = new Map(directories.map(project => [
      project.id, projectTasks(buckets.get(project.id)!, project.id, project.sort),
    ]))
    return { groups: { ...groups, scheduled: scheduled.sort(byRecent) }, tasks, archivedTree: splitByProject(groups.archived, directories) }
  }, [sessions, directories, hasScheduleHistory])
}
