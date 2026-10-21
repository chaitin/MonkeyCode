/**
 * [INPUT]: 依赖 Zustand 状态容器、会话与项目 store。
 * [OUTPUT]: 提供 useSidebarSearch（全局快捷键每请求一次搜索，计数加一）与 useSearchable（侧栏有没有东西可搜）。
 * [POS]: GlobalHotkeys 与侧栏搜索框之间的接线；搜索开关、搜索词和过滤仍归 AppSidebar。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { useProjects } from '@/features/projects/store'
import { useSessions } from '@/features/sessions/store'

// 只传“请求”不传状态：⌘K 在 GlobalHotkeys 里注册，搜索框却长在侧栏里，侧栏看到计数变了就打开搜索并聚焦
export const useSidebarSearch = create<{ requests: number; request: () => void }>((set) => ({
  requests: 0,
  request: () => set((state) => ({ requests: state.requests + 1 })),
}))

/** 会话和项目都能按名字搜；两样都没有时没什么可搜，侧栏不给入口，⌘K 也不占用 */
export function useSearchable(): boolean {
  const hasSessions = useSessions((s) => s.sessions.length > 0)
  const hasProjects = useProjects((s) => s.projects.length > 0)
  return hasSessions || hasProjects
}
