import { create } from 'zustand'
import type { Project, ProjectInput } from '@monkeyai/protocol'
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
}

export const useProjects = create<ProjectsState>((set, get) => {
  let generation = 0
  return {
    projects: [],
    loaded: false,
    loading: false,
    error: null,
    reset: () => {
      generation++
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
      set((state) => ({ projects: state.projects.map((project) => (project.id === id ? { ...project, expanded } : project)) }))
      const agent = await connect()
      if (current !== generation) return
      const project = await agent.request<Project>('_monkeyai/projects/update', { id, expanded })
      if (current === generation) set((state) => ({ projects: state.projects.map((item) => (item.id === project.id ? project : item)) }))
    },
  }
})
