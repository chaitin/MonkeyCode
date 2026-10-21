/**
 * [INPUT]: 依赖 Zustand 状态容器、会话与项目 store。
 * [OUTPUT]: 提供 useSearchDialog（搜索弹窗开关）与 useSearchable（有没有东西可搜）。
 * [POS]: 侧栏放大镜、GlobalHotkeys 的 ⌘K 与 SearchDialog 之间的接线；三处都只读写这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { useProjects } from '@/features/projects/store'
import { useSessions } from '@/features/sessions/store'

// 弹窗挂在壳层，入口却分在侧栏和全局快捷键里，开关放在这里谁都够得着
export const useSearchDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}))

/** 会话和项目都能按名字搜；两样都没有时没什么可搜，侧栏不给入口，⌘K 也不占用 */
export function useSearchable(): boolean {
  const hasSessions = useSessions((s) => s.sessions.length > 0)
  const hasProjects = useProjects((s) => s.projects.length > 0)
  return hasSessions || hasProjects
}
