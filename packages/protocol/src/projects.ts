/** 本机项目按账号保存；目录是新任务的工作目录，名称只用于展示。 */
export interface Project {
  id: string
  name: string
  cwd: string
  createdAt: string
  /** 侧栏是否展开任务列表；未记录过时由客户端按是否为当前项目决定 */
  expanded?: boolean
}

export interface ProjectInput {
  name: string
  cwd: string
}

/** 修改项目的展示信息；只改给出的字段 */
export interface ProjectUpdate {
  id: string
  name?: string
  expanded?: boolean
}

/** 调整项目顺序：插到 beforeId 前面，null 表示移到末尾；项目文件的数组顺序就是侧栏顺序 */
export interface ProjectMove {
  id: string
  beforeId: string | null
}
