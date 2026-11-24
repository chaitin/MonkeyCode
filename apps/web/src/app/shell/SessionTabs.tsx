/** 桌面侧栏收起且未浮出时显示会话页签。 */
import { useMemo } from 'react'
import { useLocation } from 'react-router'
import { useSidebar } from '@monkeyai/ui/components/sidebar'
import { useProjects } from '@/features/projects/store'
import { useSessions } from '@/features/sessions/store'
import { CompactSessionPicker } from './CompactSessionPicker'
import { useClosedTaskTabs } from './useClosedTaskTabs'
import { useSidebarSessionGroups } from './useSidebarSessionGroups'

export function SessionTabs({ previewOpen }: { previewOpen: boolean }) {
  const { open, isMobile } = useSidebar()
  const { pathname } = useLocation()
  const sessions = useSessions(state => state.sessions)
  const projects = useProjects(state => state.projects)
  const { groups, tasks } = useSidebarSessionGroups(sessions, projects)
  const current = useMemo(() => pathname.startsWith('/sessions/') ? sessions.find(session => pathname === `/sessions/${session.id}`) : undefined, [pathname, sessions])
  const projectRows = useMemo(() => projects.map(project => ({ project, tasks: tasks.get(project.id) ?? [] })), [projects, tasks])
  const { closedTabs, closeTab } = useClosedTaskTabs()
  if (isMobile || open || previewOpen) return null
  return <CompactSessionPicker current={current} sessions={sessions} groups={groups} projectRows={projectRows} closedTabs={closedTabs} onCloseTab={closeTab} />
}
