/**
 * [INPUT]: 依赖项目目录与任务排序约定。
 * [OUTPUT]: 定义项目记录、创建修改参数及排序选项。
 * [POS]: 项目业务的共享契约；目录属于选定的执行设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 项目下任务的排序方式：按哪个时间、哪个方向。未记录过时按 DEFAULT_PROJECT_SORT。 */
export const PROJECT_SORTS = ['updated-desc', 'updated-asc', 'created-desc', 'created-asc'] as const
export type ProjectSort = (typeof PROJECT_SORTS)[number]
export const DEFAULT_PROJECT_SORT: ProjectSort = 'updated-desc'
export const isProjectSort = (value: unknown): value is ProjectSort => PROJECT_SORTS.includes(value as ProjectSort)

/** 项目由执行设备按账号保存；目录是新任务的工作目录，名称只用于展示。 */
export interface Project {
  id: string
  name: string
  cwd: string
  createdAt: string
  /** 侧栏是否展开任务列表；未记录过时由客户端按是否为当前项目决定 */
  expanded?: boolean
  /** 侧栏里这个项目的任务怎么排；每个项目各记各的 */
  sort?: ProjectSort
  /** cwd 当前不指向可用目录（被改名、移走或删掉了）。每次读取时现算，不落盘 —— 文件夹随时会在应用之外变动。 */
  missing?: boolean
}

export interface ProjectInput {
  name: string
  cwd: string
}

/** 修改项目；只改给出的字段。项目的身份是 id，cwd 只是它当前指向哪个文件夹，所以换文件夹不影响它名下的任务。 */
export interface ProjectUpdate {
  id: string
  name?: string
  cwd?: string
  expanded?: boolean
  sort?: ProjectSort
}

/** 调整项目顺序：插到 beforeId 前面，null 表示移到末尾；项目文件的数组顺序就是侧栏顺序 */
export interface ProjectMove {
  id: string
  beforeId: string | null
}
