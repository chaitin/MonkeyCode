/**
 * [INPUT]: 依赖路由、会话与项目投影、新建会话路径规则。
 * [OUTPUT]: 提供 useNewSession，按当前对话所属项目打开新会话页并请求聚焦输入框；项目已删除或未加载完成时按目录现状处理。
 * [POS]: 侧栏与全局快捷键共用的导航接线层；只读投影，不创建会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useSessions } from '@/features/sessions/store'
import { useProjects } from '@/features/projects/store'
import { newSessionPath } from './new-session'

export function useNewSession() {
  const navigate = useNavigate()
  const pathname = useLocation().pathname
  return useCallback(() => {
    const { views, sessions } = useSessions.getState()
    const projectIdOfSession = (id: string) => views?.[id]?.projectId || sessions.find((session) => session.id === id)?.projectId
    // 项目列表还没读完时先按会话记录走，读完后确认项目是否还在。
    const directory = useProjects.getState()
    const projectExists = (projectId: string) => !directory.loaded || directory.projects.some((project) => project.id === projectId)
    void navigate(newSessionPath(pathname, projectIdOfSession, projectExists), { flushSync: true, state: { focusComposer: crypto.randomUUID() } })
  }, [navigate, pathname])
}
