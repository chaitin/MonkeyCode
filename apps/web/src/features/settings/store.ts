import { create } from 'zustand'
import { connect } from '@/services/acp'

import type { ConfigStatus, HttpRequestTrace, ModelListing, ModelProtocol, ModelThinking, ResourceOwnership, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
export type { ModelListing, UserModel, UserModelInput } from '@monkeyai/protocol'
export type ModelType = ModelProtocol

// 模型目录是运行时内存中的服务端视图；个人编辑操作直接请求服务端。
export interface McpServer {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface Expert extends ResourceOwnership {
  id: string
  name: string
  description: string
  category?: string
  tags?: string[]
  prompt: string
  skills: string[]
  tools: string[]
  mcp_tools: string[]
  model: string
  source: 'builtin' | 'user' | 'server'
}

export interface SkillInfo {
  name: string
  description: string
  path: string
}

export interface ServerResource extends ResourceOwnership {
  id: string
  name: string
  description: string
  required: boolean
  version: string | null
  updated_at: string
}
export interface ServerSkill extends ServerResource {
  ready: boolean
  tags: { id: string; name: string }[]
}
export interface ServerExpert extends ServerResource {
  available: boolean
  issues: unknown[]
  prompt: string
  default_model_id: string
  skills: string[]
}
export interface ServerConnector extends ResourceOwnership {
  id: string
  name: string
  provider_identifier?: string
  authorization_mode?: string
  authorization_status: string
  connection_status?: string
  tools: { name: string; description?: string }[]
}

export interface ConfigView {
  models: { default_model_id: string; all: ModelListing[]; thinking: Record<string, ModelThinking>; status: ConfigStatus | null }
  mcp: McpServer[]
  /** 我的规则正文 */
  rules: string
  /** 服务器返回的团队、自有或与我共享的资源，只读 */
  server: { rules: ServerResource[]; skills: ServerSkill[]; experts: ServerExpert[]; connectors: ServerConnector[] }
  workspace: { additional_directories: string[]; last_workspace: string }
  experts: Expert[]
  skills: SkillInfo[]
  skillsDir: string
  engineDir: string
}

export interface RuntimeStatus {
  serverUrl?: string
  httpRequests?: HttpRequestTrace[]
  engine: { name: string; version: string; protocolVersion: string; capabilities: string[] } | null
  engineBin: string | null
  engineDir: string
  profileDir: string
  sessions: { id: string; status: string; engineActive: boolean }[]
}

interface SettingsState {
  config: ConfigView | null
  status: RuntimeStatus | null
  loading: boolean
  error: string | null
  /** 有改动还没重启引擎 */
  needsRestart: boolean
  reset(): void
  load(): Promise<void>
  loadStatus(): Promise<void>
  getModel(id: string): Promise<UserModel>
  searchUsers(query: string): Promise<UserSummary[]>
  getModelRecipients(id: string): Promise<UserSummary[]>
  shareModel(id: string, userIds: string[]): Promise<void>
  revokeModelShare(id: string, userIds: string[]): Promise<void>
  saveModel(input: UserModelInput, id?: string): Promise<void>
  deleteModel(id: string): Promise<void>
  rememberThinking(model: string, thinking: ModelThinking): Promise<void>
  saveMcp(servers: McpServer[]): Promise<void>
  saveRules(content: string): Promise<void>
  saveWorkspace(dirs: string[]): Promise<void>
  saveExperts(experts: Omit<Expert, 'source'>[]): Promise<void>
  importSkill(path: string): Promise<void>
  removeSkill(name: string): Promise<void>
  syncNow(): Promise<void>
  restartEngine(): Promise<void>
}

export const useSettings = create<SettingsState>((set, get) => {
  let generation = 0
  const apply = async (method: string, params: unknown, restart = false) => {
    const current = generation
    const agent = await connect()
    if (current !== generation) return
    const config = await agent.request<ConfigView>(method, params)
    if (current !== generation) return
    set({ config, error: null, needsRestart: get().needsRestart || restart })
  }
  const applySharing = async (method: string, id: string, userIds: string[]) => {
    const current = generation
    await apply(method, { id, user_ids: userIds })
    // 被账号切换中止或丢弃的请求，不能作为共享成功通知给界面。
    if (current !== generation) throw new Error('Account changed during sharing')
  }
  return {
    config: null,
    status: null,
    loading: false,
    error: null,
    needsRestart: false,

    reset: () => {
      generation++
      set({ config: null, status: null, loading: false, error: null, needsRestart: false })
    },
    load: async () => {
      const current = generation
      set({ loading: true })
      try {
        const agent = await connect()
        const [config, status] = await Promise.all([agent.request<ConfigView>('_monkeyai/config/get', {}), agent.request<RuntimeStatus>('_monkeyai/runtime/status', {})])
        if (current === generation) set({ config, status, loading: false, error: null })
      } catch (err) {
        if (current === generation) set({ loading: false, error: (err as Error).message })
      }
    },
    loadStatus: async () => {
      const current = generation
      const status = await (await connect()).request<RuntimeStatus>('_monkeyai/runtime/status', {})
      if (current === generation) set({ status })
    },
    getModel: async (id) => (await connect()).request<UserModel>('_monkeyai/config/models/get', { id }),
    searchUsers: async (query) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return []
      const users = await agent.request<UserSummary[]>('_monkeyai/users/search', { q: query, limit: 20 })
      return current === generation ? users : []
    },
    getModelRecipients: async (id) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return []
      const users = await agent.request<UserSummary[]>('_monkeyai/config/models/recipients', { id })
      return current === generation ? users : []
    },
    shareModel: (id, userIds) => applySharing('_monkeyai/config/models/share', id, userIds),
    revokeModelShare: (id, userIds) => applySharing('_monkeyai/config/models/unshare', id, userIds),
    saveModel: (input, id) => apply('_monkeyai/config/models/save', { input, id }),
    deleteModel: (id) => apply('_monkeyai/config/models/delete', { id }),
    rememberThinking: async (model, thinking) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const saved = await agent.request<{ model: string; thinking: ModelThinking }>('_monkeyai/preferences/model-thinking/set', { model, thinking })
      if (current !== generation) return
      set((state) =>
        state.config ? { config: { ...state.config, models: { ...state.config.models, thinking: { ...state.config.models.thinking, [saved.model]: saved.thinking } } } } : {},
      )
    },
    saveMcp: (servers) => apply('_monkeyai/config/mcp/set', { servers }, true),
    saveRules: (content) => apply('_monkeyai/config/rules/set', { content }),
    saveWorkspace: (dirs) => apply('_monkeyai/config/workspace/set', { additional_directories: dirs }, true),
    saveExperts: (experts) => apply('_monkeyai/config/experts/set', { experts }, false),
    importSkill: (path) => apply('_monkeyai/config/skills/import', { path }, false),
    removeSkill: (name) => apply('_monkeyai/config/skills/remove', { name }, false),
    syncNow: async () => {
      await apply('_monkeyai/config/sync', {}, false)
      const error = get().config?.models.status?.error
      if (error) throw new Error(error)
    },
    restartEngine: async () => {
      const agent = await connect()
      await agent.request('_monkeyai/runtime/restart', {})
      set({ needsRestart: false })
      await get().loadStatus()
    },
  }
})
