/**
 * [INPUT]: 只接收当前路径、会话项目查询与可选的“项目仍存在”判断。
 * [OUTPUT]: 提供 newSessionPath：对话页沿用该对话的项目，项目页保持当前项目，其余页面回通用新会话；项目已删除时也回通用新会话。
 * [POS]: 新建会话入口的纯路径规则；侧栏按钮与全局快捷键共用，不依赖路由实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

const SESSION_ROUTE = /^\/sessions\/([^/]+)\/?$/
const PROJECT_ROUTE = /^\/projects\/([^/]+)\/?$/

function decodePathSegment(value: string) {
  try { return decodeURIComponent(value) } catch { return value }
}

/**
 * 新建会话仍留在上一个对话所属的项目里；已经在项目页时保持该项目。
 * 创建中页面和普通页面没有可继承的对话，回通用新会话。
 */
export function newSessionPath(
  pathname: string,
  projectIdOfSession: (id: string) => string | undefined,
  projectExists: (projectId: string) => boolean = () => true,
): string {
  const project = PROJECT_ROUTE.exec(pathname)
  if (project) return `/projects/${project[1]}`
  const session = SESSION_ROUTE.exec(pathname)
  if (!session || session[1] === 'creating') return '/'
  const projectId = projectIdOfSession(decodePathSegment(session[1]))
  // 项目已被删除时不能把新任务带到一个不存在的项目页，退回通用新会话。
  if (!projectId || !projectExists(projectId)) return '/'
  return `/projects/${encodeURIComponent(projectId)}`
}
