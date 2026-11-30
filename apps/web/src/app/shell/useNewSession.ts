/**
 * [INPUT]: 依赖路由、会话与项目投影、新建会话路径规则。
 * [OUTPUT]: 按当前对话所属项目打开创建页；从专家回执进入时带上专家和独立的新草稿，不修改原对话。
 * [POS]: 侧栏与全局快捷键共用的导航接线层；只读投影，不创建会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useSessions } from '@/features/sessions/store'
import { useProjects } from '@/features/projects/store'
import { newSessionPath } from './new-session'

export function useNewSession(expertId?: string) {
  const navigate = useNavigate()
  const pathname = useLocation().pathname
  return useCallback(() => {
    const { views, sessions } = useSessions.getState()
    const projectIdOfSession = (id: string) => views?.[id]?.projectId || sessions.find((session) => session.id === id)?.projectId
    // 项目列表还没读完时先按会话记录走，读完后确认项目是否还在。
    const directory = useProjects.getState()
    const projectExists = (projectId: string) => !directory.loaded || directory.projects.some((project) => project.id === projectId)
    const path = newSessionPath(pathname, projectIdOfSession, projectExists)
    const focusComposer = crypto.randomUUID()
    const search = expertId ? '?' + new URLSearchParams({ expert: expertId, draft: focusComposer }) : ''
    void navigate(path + search, { flushSync: true, state: { focusComposer } })
  }, [navigate, pathname, expertId])
}
