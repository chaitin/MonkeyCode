import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { codePointLength, isProjectSort, type Project, type ProjectInput, type ProjectMove, type ProjectUpdate } from '@monkeyai/protocol'
import { readJson, writeJson } from './files.ts'

/** 存储抛出的原因码。界面按它显示具体提示，所以运行时边界必须把它放进错误的结构化字段，
 * 不能让 ACP 把普通 Error 包成 Internal error 信封 —— 那样原因就只剩在 data.details 里没人读。 */
export const PROJECT_ERRORS: readonly string[] = ['project_name_invalid', 'project_folder_invalid', 'project_folder_exists', 'project_folder_missing', 'project_not_found']

/** 路径此刻是否指向一个可用目录。cwd 只在创建项目时校验过一次，之后用户随时会在应用之外改名、移走或删掉它。 */
export function folderAvailable(cwd: string): boolean {
  try {
    return statSync(cwd).isDirectory()
  } catch {
    return false
  }
}

export class ProjectStore {
  private readonly file: string

  constructor(profileDir: string) {
    this.file = join(profileDir, 'projects.json')
  }

  /** 落盘的原样记录。所有写路径都基于它，免得把 missing 这种派生字段写回文件。 */
  private read(): Project[] {
    return readJson<Project[]>(this.file) ?? []
  }

  /** 发给客户端前标出文件夹已经不可用的项目，让界面能把它们显示成失效状态而不是照常可点。 */
  private mark(project: Project): Project {
    return folderAvailable(project.cwd) ? project : { ...project, missing: true }
  }

  list(): Project[] {
    return this.read().map((project) => this.mark(project))
  }

  get(id: string): Project | undefined {
    return this.read().find((project) => project.id === id)
  }

  /** 归一化成真实路径并确认它是个已存在的目录。realpathSync.native 才会规范大小写：
   * 不规范的话，同一个目录用 foo 和 Foo 各加一次都不算重复，去重就形同虚设。 */
  private folder(input: unknown): string {
    if (typeof input !== 'string' || !isAbsolute(input)) throw new Error('project_folder_invalid')
    try {
      const cwd = realpathSync.native(input)
      if (!statSync(cwd).isDirectory()) throw new Error('not_directory')
      return cwd
    } catch {
      throw new Error('project_folder_invalid')
    }
  }

  private projectName(input: unknown): string {
    const name = typeof input === 'string' ? input.trim() : ''
    if (!name || codePointLength(name) > 80) throw new Error('project_name_invalid')
    return name
  }

  create(input: ProjectInput): Project {
    const name = this.projectName(input.name)
    const cwd = this.folder(input.cwd)
    const projects = this.read()
    if (projects.some((project) => project.cwd === cwd)) throw new Error('project_folder_exists')
    const project: Project = { id: randomUUID(), name, cwd, createdAt: new Date().toISOString() }
    writeJson(this.file, [project, ...projects])
    return project
  }

  /** 调整顺序：把 id 插到 beforeId 前面，null 表示移到末尾；文件里的数组顺序就是侧栏顺序 */
  move(input: ProjectMove): Project[] {
    const projects = this.read()
    const index = projects.findIndex((project) => project.id === input.id)
    if (index < 0) throw new Error('project_not_found')
    if (input.beforeId === input.id) return projects.map((project) => this.mark(project))
    const [project] = projects.splice(index, 1)
    const target = input.beforeId === null ? projects.length : projects.findIndex((item) => item.id === input.beforeId)
    if (target < 0) throw new Error('project_not_found')
    projects.splice(target, 0, project)
    writeJson(this.file, projects)
    return projects.map((item) => this.mark(item))
  }

  update(input: ProjectUpdate): Project {
    const projects = this.read()
    const index = projects.findIndex((project) => project.id === input.id)
    if (index < 0) throw new Error('project_not_found')
    const name = input.name === undefined ? undefined : this.projectName(input.name)
    // 换文件夹：项目的身份是 id，路径只是它当前指向哪里。文件夹被改名或移走之后，这是把书签接回去的办法。
    const cwd = input.cwd === undefined ? undefined : this.folder(input.cwd)
    if (cwd !== undefined && projects.some((project) => project.id !== input.id && project.cwd === cwd)) throw new Error('project_folder_exists')
    // 排序只是本机的显示偏好，认不出来的值保持原样，不因为一个坏字段让改名或换文件夹一起失败
    const sort = isProjectSort(input.sort) ? input.sort : undefined
    const project: Project = { ...projects[index], ...(name ? { name } : {}), ...(cwd ? { cwd } : {}), ...(typeof input.expanded === 'boolean' ? { expanded: input.expanded } : {}), ...(sort ? { sort } : {}) }
    projects[index] = project
    writeJson(this.file, projects)
    return this.mark(project)
  }

  /** 只删这条书签。会话自己记着 projectId，但侧栏按现有项目分组，匹配不上就回到主列表，所以不动会话。 */
  remove(id: string): Project[] {
    const projects = this.read()
    const rest = projects.filter((project) => project.id !== id)
    if (rest.length === projects.length) throw new Error('project_not_found')
    writeJson(this.file, rest)
    return rest.map((project) => this.mark(project))
  }
}
