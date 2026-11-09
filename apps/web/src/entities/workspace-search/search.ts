/**
 * [INPUT]: 依赖 ACP 工作区搜索协议及可取消请求。
 * [OUTPUT]: 按会话或目录搜索文件；不缓存结果、不修改工作区选择。
 * [POS]: 输入框文件引用与文件目录树共用的搜索入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceSearchRequest, WorkspaceSearchResult } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'

/** 会话页按会话搜，首页还没有会话时按选好的文件夹搜 */
export type WorkspaceSearchScope = { sessionId: string } | { cwd: string }

/** 输入框 @ 引用文件的候选：模糊搜索工作区里的文件和目录；结果只给浮层用，不进 store */
export async function searchWorkspaceFiles(scope: WorkspaceSearchScope, query: string, signal?: AbortSignal): Promise<WorkspaceSearchResult> {
  const agent = await connect()
  const params: WorkspaceSearchRequest = { ...scope, query }
  return agent.request<WorkspaceSearchResult>(M.workspaceSearch.name, params, signal ? { cancellationSignal: signal } : undefined)
}
