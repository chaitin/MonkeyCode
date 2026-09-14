import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Project, ProjectInput, ProjectUpdate } from '@monkeyai/protocol'
import { readJson, writeJson } from './files.ts'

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

  update(input: ProjectUpdate): Project {
    const projects = this.list()
    const index = projects.findIndex((project) => project.id === input.id)
    if (index < 0) throw new Error('project_not_found')
    const project: Project = { ...projects[index], ...(typeof input.expanded === 'boolean' ? { expanded: input.expanded } : {}) }
    projects[index] = project
    writeJson(this.file, projects)
    return project
  }
}
