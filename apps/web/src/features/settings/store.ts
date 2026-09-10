import { create } from 'zustand'
import { connect } from '@/services/acp'

import type { ConfigStatus, ModelListing, ModelProtocol, ModelThinking, ResourceOwnership, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
import type {
  ConnectorAuthorization,
  ConnectorAuthorizationStatus,
  ConnectorTestResult,
  ManagedResources,
  ManagedResourceType,
  MCPGateway,
  MCPTool,
  ResourceDetail,
  ResourceInputs,
  ShareableResourceType,
  SkillManifest,
  SkillContent,
  SkillImportSource,
  UserConnectorProvider,
  UserSkill,
} from '@monkeyai/protocol'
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
export interface ServerRule extends ServerResource {
  content: string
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
  provider_id: string
  provider_identifier?: string
  authorization_mode?: string
  authorization_method?: string | null
  authorization_status: string
  connection_status?: string
  capabilities?: string[]
  mcp_gateway?: MCPGateway
  tools: { name: string; description?: string }[]
}

export interface ConfigView {
  models: { default_model_id: string; all: ModelListing[]; thinking: Record<string, ModelThinking>; status: ConfigStatus | null }
  mcp: McpServer[]
  /** 我的规则正文 */
  rules: string
  /** 服务器返回的团队、自有或与我共享的资源，只读 */
  server: { rules: ServerRule[]; skills: ServerSkill[]; experts: ServerExpert[]; connectors: ServerConnector[] }
  workspace: { additional_directories: string[]; last_workspace: string }
  experts: Expert[]
  skills: SkillInfo[]
  skillsDir: string
  engineDir: string
}

export interface RuntimeStatus {
  serverUrl?: string
  engine: { name: string; version: string; protocolVersion: string; capabilities: string[] } | null
  engineBin: string | null
  engineDir: string
  profileDir: string
  sessions: { id: string; status: string; engineActive: boolean }[]
}

export interface SkillImportProgress {
  completed: number
  total: number
  current?: string
  currentPath?: string
  results: SkillImportResult[]
}
export interface SkillImportResult {
  path: string
  name: string
  error: string | null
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
  saveModel(input: UserModelInput, id?: string): Promise<void>
  deleteModel(id: string): Promise<void>
  rememberThinking(model: string, thinking: ModelThinking): Promise<void>
  saveMcp(servers: McpServer[]): Promise<void>
  saveExperts(experts: Omit<Expert, 'source'>[]): Promise<void>
  syncNow(): Promise<void>
  restartEngine(): Promise<void>
  getResource<K extends ManagedResourceType>(kind: K, id: string): Promise<ResourceDetail<ManagedResources[K]>>
  saveResource<K extends ManagedResourceType>(kind: K, input: ResourceInputs[K], id?: string, etag?: string): Promise<ResourceDetail<ManagedResources[K]>>
  deleteResource(kind: ManagedResourceType, id: string, etag: string): Promise<void>
  listProviders(): Promise<UserConnectorProvider[]>
  getSkillManifest(id: string): Promise<SkillManifest>
  getSkillContent(id: string): Promise<SkillContent>
  uploadSkill(path: string, id?: string, etag?: string): Promise<ResourceDetail<UserSkill>>
  discoverSkills(paths: string[]): Promise<SkillImportSource[]>
  importSkills(sources: SkillImportSource[], onProgress?: (progress: SkillImportProgress) => void): Promise<SkillImportResult[]>
  createSkill(input: { name: string; description: string; content: string }): Promise<ResourceDetail<UserSkill>>
  getRecipients(kind: ShareableResourceType, id: string): Promise<UserSummary[]>
  shareResource(kind: ShareableResourceType, id: string, userIds: string[], remove?: boolean): Promise<void>
  setConnectorCredential(id: string, headers: Record<string, string> | null): Promise<void>
  testConnector(id: string): Promise<ConnectorTestResult>
  getConnectorTools(id: string): Promise<MCPTool[]>
  authorizeConnector(id: string): Promise<ConnectorAuthorization>
  getConnectorAuthorization(id: string): Promise<ConnectorAuthorizationStatus>
}

export const useSettings = create<SettingsState>((set, get) => {
  let generation = 0
  const query = async <T>(method: string, params: unknown): Promise<T> => {
    const current = generation
    const agent = await connect()
    if (current !== generation) throw new Error('Account changed')
    try {
      const response = await agent.request<T>('_monkeyai/resources/' + method, params)
      if (current !== generation) throw new Error('Account changed')
      return response
    } catch (error) {
      if (current !== generation) throw new Error('Account changed')
      // ACP 将普通异常的安全描述放在 data.details，保留 412 等可处理的错误。
      const details = (error as { data?: { details?: unknown } } | null)?.data?.details
      throw typeof details === 'string' ? new Error(details) : error
    }
  }
  const mutate = async <T>(method: string, params: unknown, restart = false): Promise<T> => {
    const current = generation
    const response = await query<{ result: T; config: ConfigView }>(method, params)
    if (current !== generation) throw new Error('Account changed')
    set({ config: response.config, error: null, needsRestart: get().needsRestart || restart })
    return response.result
  }
  const apply = async (method: string, params: unknown, restart = false) => {
    const current = generation
    const agent = await connect()
    if (current !== generation) throw new Error('Account changed')
    const config = await agent.request<ConfigView>(method, params)
    if (current !== generation) throw new Error('Account changed')
    set({ config, error: null, needsRestart: get().needsRestart || restart })
  }
  return {
    config: null,
    status: null,
    loading: false,
    error: null,
    needsRestart: false,
    getResource: (kind, id) => query('get', { kind, id }),
    saveResource: (kind, input, id, etag) => mutate('save', { kind, input, id, etag }, kind === 'connector' || kind === 'provider'),
    deleteResource: (kind, id, etag) => mutate('delete', { kind, id, etag }, kind === 'connector' || kind === 'provider'),
    listProviders: () => query('providers', {}),
    getSkillManifest: (id) => query('skills/manifest', { id }),
    getSkillContent: (id) => query('skills/content', { id }),
    uploadSkill: (path, id, etag) => mutate('skills/import', { path, id, etag }),
    discoverSkills: (paths) => query('skills/discover', { paths }),
    importSkills: async (sources, onProgress) => {
      const current = generation
      const results: SkillImportResult[] = []
      for (const source of sources) {
        if (current !== generation) throw new Error('Account changed')
        onProgress?.({ completed: results.length, total: sources.length, current: source.skillName ?? source.name, currentPath: source.path, results: [...results] })
        let error = source.error ?? null
        if (!error) {
          try {
            await get().uploadSkill(source.path)
          } catch (err) {
            if (current !== generation) throw new Error('Account changed')
            error = err instanceof Error ? err.message : String(err)
          }
        }
        results.push({ path: source.path, name: source.skillName ?? source.name, error })
      }
      if (current !== generation) throw new Error('Account changed')
      onProgress?.({ completed: results.length, total: sources.length, results: [...results] })
      return results
    },
    createSkill: (input) => mutate('skills/create', input),
    getRecipients: (kind, id) => query('recipients', { kind, id }),
    shareResource: (kind, id, userIds, remove = false) => mutate('share', { kind, id, user_ids: userIds, remove }),
    setConnectorCredential: (id, headers) => mutate('connectors/credential', { id, headers }, true),
    testConnector: (id) => mutate('connectors/test', { id }, true),
    getConnectorTools: (id) => query('connectors/tools', { id }),
    authorizeConnector: (id) => query('connectors/authorize', { id }),
    getConnectorAuthorization: async (id) => {
      const current = generation
      const result = await query<ConnectorAuthorizationStatus>('connectors/authorization', { id })
      if (current !== generation) throw new Error('Account changed')
      if (result.status === 'authorized') set({ needsRestart: true })
      return result
    },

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
    saveExperts: (experts) => apply('_monkeyai/config/experts/set', { experts }, false),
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
