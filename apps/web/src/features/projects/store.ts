/**
 * [INPUT]: 依赖 ACP 连接、项目协议与 Zustand 状态容器。
 * [OUTPUT]: 提供 useProjects，读取、创建、更新、排序和移除项目；开合保存去掉等值回写并忽略较早回执。
 * [POS]: projects 的状态入口；目录身份由运行时保存，账号纪元隔离迟到响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { Project, ProjectInput, ProjectSort } from '@monkeyai/protocol'
import { connect } from '@/services/acp'

interface ProjectsState {
  projects: Project[]
  loaded: boolean
  loading: boolean
  error: string | null
  reset(): void
  load(): Promise<void>
  create(input: ProjectInput): Promise<Project>
  /** 记住项目在侧栏是否展开；先改界面再写回本机 */
  setExpanded(id: string, expanded: boolean): Promise<void>
  /** 记住这个项目的任务怎么排；同样先改界面再写回本机 */
  setSort(id: string, sort: ProjectSort): Promise<void>
  /** 调整顺序：插到 beforeId 前面，null 表示末尾；先改界面，运行时返回的完整顺序为准 */
  move(id: string, beforeId: string | null): Promise<void>
  rename(id: string, name: string): Promise<void>
  /** 把项目指到另一个文件夹；id 不变，所以它名下的任务都还在，下次运行时切到新目录 */
  relocate(id: string, cwd: string): Promise<Project>
  /** 只移除这条项目书签；它下面的会话保留，回到按时间分组的主列表 */
  remove(id: string): Promise<void>
}

export const useProjects = create<ProjectsState>((set, get) => {
  let generation = 0
  const expansionVersions = new Map<string, number>()
  return {
    projects: [],
    loaded: false,
    loading: false,
    error: null,
    reset: () => {
      generation++
      expansionVersions.clear()
      set({ projects: [], loaded: false, loading: false, error: null })
    },
    load: async () => {
      if (get().loading) return
      const current = generation
      set({ loading: true, error: null })
      try {
        const agent = await connect()
        if (current !== generation) return
        const projects = await agent.request<Project[]>('_monkeyai/projects/list', {})
        if (current === generation)
          set((state) => ({ projects: [...projects, ...state.projects.filter((project) => !projects.some((item) => item.id === project.id))], loaded: true, loading: false }))
      } catch (error) {
        if (current === generation) set({ loading: false, error: (error as Error).message })
      }
    },
    create: async (input) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const project = await agent.request<Project>('_monkeyai/projects/create', input)
      if (current !== generation) throw new Error('Account changed')
      set((state) => ({ projects: [project, ...state.projects.filter((item) => item.id !== project.id)] }))
      return project
    },
    setExpanded: async (id, expanded) => {
      const current = generation
      const version = (expansionVersions.get(id) ?? 0) + 1
      expansionVersions.set(id, version)
      set((state) => state.projects.some(project => project.id === id && project.expanded !== expanded)
        ? { projects: state.projects.map((project) => (project.id === id ? { ...project, expanded } : project)) }
        : state)
      const agent = await connect()
      if (current !== generation) return
      const project = await agent.request<Project>('_monkeyai/projects/update', { id, expanded })
      if (current === generation && expansionVersions.get(id) === version) set((state) => {
        const previous = state.projects.find(item => item.id === project.id)
        if (!previous || (Object.keys(previous).length === Object.keys(project).length &&
          (Object.keys(project) as (keyof Project)[]).every(key => Object.is(previous[key], project[key])))) return state
        return { projects: state.projects.map(item => item.id === project.id ? project : item) }
      })
    },
    setSort: async (id, sort) => {
      const current = generation
      set((state) => ({ projects: state.projects.map((project) => (project.id === id ? { ...project, sort } : project)) }))
      const agent = await connect()
      if (current !== generation) return
      const project = await agent.request<Project>('_monkeyai/projects/update', { id, sort })
      if (current === generation) set((state) => ({ projects: state.projects.map((item) => (item.id === project.id ? project : item)) }))
    },
    move: async (id, beforeId) => {
      const current = generation
      set((state) => {
        const projects = [...state.projects]
        const index = projects.findIndex((project) => project.id === id)
        if (index < 0 || beforeId === id) return state
        const [project] = projects.splice(index, 1)
        const target = beforeId === null ? projects.length : projects.findIndex((item) => item.id === beforeId)
        if (target < 0) return state
        projects.splice(target, 0, project)
        return { projects }
      })
      const agent = await connect()
      if (current !== generation) return
      const projects = await agent.request<Project[]>('_monkeyai/projects/move', { id, beforeId })
      if (current === generation) set({ projects })
    },
    rename: async (id, name) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return
      const project = await agent.request<Project>('_monkeyai/projects/update', { id, name })
      if (current === generation) set((state) => ({ projects: state.projects.map((item) => (item.id === project.id ? project : item)) }))
    },
    relocate: async (id, cwd) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const project = await agent.request<Project>('_monkeyai/projects/update', { id, cwd })
      if (current !== generation) throw new Error('Account changed')
      set((state) => ({ projects: state.projects.map((item) => (item.id === project.id ? project : item)) }))
      return project
    },
    remove: async (id) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return
      const projects = await agent.request<Project[]>('_monkeyai/projects/remove', { id })
      if (current === generation) set({ projects })
    },
  }
})
