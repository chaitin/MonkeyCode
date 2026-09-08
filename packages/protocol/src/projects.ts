/** 本机项目按账号保存；目录是新任务的工作目录，名称只用于展示。 */
export interface Project {
  id: string
  name: string
  cwd: string
  createdAt: string
}

export interface ProjectInput {
  name: string
  cwd: string
}
