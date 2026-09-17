import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Project, ProjectInput, ProjectMove, ProjectUpdate } from '@monkeyai/protocol'
import { readJson, writeJson } from './files.ts'

/** 存储抛出的原因码。界面按它显示具体提示，所以运行时边界必须把它放进错误的结构化字段，
 * 不能让 ACP 把普通 Error 包成 Internal error 信封 —— 那样原因就只剩在 data.details 里没人读。 */
export const PROJECT_ERRORS: readonly string[] = ['project_name_invalid', 'project_folder_invalid', 'project_folder_exists', 'project_not_found']

export class ProjectStore {
  private readonly file: string

  constructor(profileDir: string) {
    this.file = join(profileDir, 'projects.json')
  }

  list(): Project[] {
    return readJson<Project[]>(this.file) ?? []
  }

  get(id: string): Project | undefined {
    return this.list().find((project) => project.id === id)
  }

  create(input: ProjectInput): Project {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 80) throw new Error('project_name_invalid')
    if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw new Error('project_folder_invalid')
    let cwd: string
    try {
      cwd = realpathSync(input.cwd)
      if (!statSync(cwd).isDirectory()) throw new Error('not_directory')
    } catch {
      throw new Error('project_folder_invalid')
    }
    const projects = this.list()
    if (projects.some((project) => project.cwd === cwd)) throw new Error('project_folder_exists')
    const project: Project = { id: randomUUID(), name, cwd, createdAt: new Date().toISOString() }
    writeJson(this.file, [project, ...projects])
    return project
  }

  /** 调整顺序：把 id 插到 beforeId 前面，null 表示移到末尾；文件里的数组顺序就是侧栏顺序 */
  move(input: ProjectMove): Project[] {
    const projects = this.list()
    const index = projects.findIndex((project) => project.id === input.id)
    if (index < 0) throw new Error('project_not_found')
    if (input.beforeId === input.id) return projects
    const [project] = projects.splice(index, 1)
    const target = input.beforeId === null ? projects.length : projects.findIndex((item) => item.id === input.beforeId)
    if (target < 0) throw new Error('project_not_found')
    projects.splice(target, 0, project)
    writeJson(this.file, projects)
    return projects
  }

  update(input: ProjectUpdate): Project {
    const projects = this.list()
    const index = projects.findIndex((project) => project.id === input.id)
    if (index < 0) throw new Error('project_not_found')
    let name: string | undefined
    if (input.name !== undefined) {
      name = input.name.trim()
      if (!name || name.length > 80) throw new Error('project_name_invalid')
    }
    const project: Project = { ...projects[index], ...(name ? { name } : {}), ...(typeof input.expanded === 'boolean' ? { expanded: input.expanded } : {}) }
    projects[index] = project
    writeJson(this.file, projects)
    return project
  }

  /** 只删这条书签。会话自己记着 projectId，但侧栏按现有项目分组，匹配不上就回到主列表，所以不动会话。 */
  remove(id: string): Project[] {
    const projects = this.list()
    const rest = projects.filter((project) => project.id !== id)
    if (rest.length === projects.length) throw new Error('project_not_found')
    writeJson(this.file, rest)
    return rest
  }
}
