/**
 * [INPUT]: 依赖会话视图版本、ACP 连接和账号代次。
 * [OUTPUT]: 提交带观察版本的配置变更，拒绝把迟到回执应用到较新视图。
 * [POS]: 会话配置提交边界；冲突及模式或专家切换失败重读真实状态，不自动重放用户变更；恢复期间切换账号丢弃旧错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@/services/acp'
import { ErrorCode } from '@monkeyai/protocol'
import { errorMessage } from '@/shared/errors'
import type { SessionView } from './types'

interface Options {
  connect(): Promise<Pick<ClientContext, 'request'>>
  epoch(): number
  current(epoch: number): boolean
  view(id: string): SessionView | undefined
  patch(id: string, update: (view: SessionView) => SessionView): void
  refresh(id: string): Promise<void>
}
const guarded = new Set(['session/set_mode', '_monkeyai/session/expert/set', '_monkeyai/session/model/set', '_monkeyai/session/media-models/set', '_monkeyai/session/thinking/set'])

export function createSessionConfigurator(options: Options) {
  return async <T>(id: string, method: string, params: Record<string, unknown>): Promise<T | undefined> => {
    const epoch = options.epoch()
    const expectedRevision = options.view(id)?.configurationRevision ?? 0
    const request = guarded.has(method) ? { ...params, _meta: { ...params._meta as Record<string, unknown>, expectedRevision } } : params
    options.patch(id, view => ({ ...view, configuring: true }))
    try {
      const agent = await options.connect()
      if (!options.current(epoch)) return
      const result = await agent.request<T>(method, request)
      if (!options.current(epoch)) return
      const revision = (result as { _meta?: { configurationRevision?: number } })?._meta?.configurationRevision
      if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) {
        if (revision < (options.view(id)?.configurationRevision ?? 0)) return
        options.patch(id, view => ({ ...view, configurationRevision: revision }))
      }
      return result
    } catch (error) {
      if (!options.current(epoch)) return
      if (method === 'session/set_mode' || method === '_monkeyai/session/expert/set' || errorMessage(error) === ErrorCode.configurationConflict) await options.refresh(id).catch(() => {})
      if (!options.current(epoch)) return
      throw error
    } finally {
      if (options.current(epoch)) options.patch(id, view => ({ ...view, configuring: false }))
    }
  }
}
