import { create } from 'zustand'
import { connect } from '@/services/acp'

import type { ConfigStatus, ConversationRule, ExpertSummary, LocalExpertDefinition, ModelListing, ModelProtocol, ModelThinking, ResourceOwnership, ResourcePreferences, ResourcePreferenceChange, SessionResourceState, SkillCommand, ToolFilter, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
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
  AgentConnector,
  ConnectorCredential,
  CredentialDetail,
  CredentialInput,
  CredentialPatch,
  UserSkill,
} from '@monkeyai/protocol'
export type { ModelListing, UserModel, UserModelInput } from '@monkeyai/protocol'
export type ModelType = ModelProtocol

// 模型目录是运行时内存中的服务端视图；个人编辑操作直接请求服务端。
export interface McpServer extends ResourceOwnership {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  tool_states?: Record<string, boolean>
  tool_filter?: ToolFilter
}

export interface Expert extends LocalExpertDefinition, ResourceOwnership {
  source: 'user' | 'server'
}

export interface SkillInfo extends ResourceOwnership {
  id: string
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
  resourceId: string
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
export interface ServerConnector extends AgentConnector { runtimeName: string }

export interface ConfigView {
  viewRevision: number
  resourcePreferences: ResourcePreferences
  resourceSkills: (ResourceOwnership & { id: string; name: string; description: string; version: string; enabled: boolean; commandName?: string; invokable?: boolean; error?: string })[]
  resourceRules: ConversationRule[]
  rulesReady: boolean
  expertIssues: Record<string, string>
  expertSummaries: ExpertSummary[]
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
  getSkillCommands(sessionId: string): Promise<SkillCommand[]>
  setSessionResourceEnabled(sessionId: string, id: string, enabled: boolean): Promise<void>
  setSessionToolEnabled(sessionId: string, server: string, name: string, enabled: boolean): Promise<void>
  setSessionBuiltinToolEnabled(sessionId: string, name: string, enabled: boolean): Promise<void>
  sessionResources: Record<string, SessionResourceState>
  receiveResources(state: SessionResourceState): void
  loadResources(sessionId: string): Promise<void>
  setResourceEnabled(id: string, enabled: boolean): Promise<void>
  setToolEnabled(server: string, name: string, enabled: boolean): Promise<void>
  setBuiltinToolEnabled(name: string, enabled: boolean): Promise<void>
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
  getSkillManifest(id: string): Promise<SkillManifest>
  getSkillContent(id: string): Promise<SkillContent>
  uploadSkill(path: string, id?: string, etag?: string): Promise<ResourceDetail<UserSkill>>
  discoverSkills(paths: string[]): Promise<SkillImportSource[]>
  importSkills(sources: SkillImportSource[], onProgress?: (progress: SkillImportProgress) => void): Promise<SkillImportResult[]>
  createSkill(input: { name: string; description: string; content: string }): Promise<ResourceDetail<UserSkill>>
  getRecipients(kind: ShareableResourceType, id: string): Promise<UserSummary[]>
  shareResource(kind: ShareableResourceType, id: string, userIds: string[], remove?: boolean): Promise<void>
  listCredentials(id: string): Promise<ConnectorCredential[]>
  getCredential(id: string, credentialId: string): Promise<CredentialDetail>
  createCredential(id: string, input: CredentialInput): Promise<CredentialDetail>
  updateCredential(id: string, credentialId: string, input: CredentialPatch, etag: string): Promise<CredentialDetail>
  revokeCredential(id: string, credentialId: string, etag: string): Promise<void>
  setSessionCredential(sessionId: string, connectorId: string, credentialId: string): Promise<void>
  testConnector(id: string, credentialId?: string): Promise<ConnectorTestResult>
  getConnectorTools(id: string, credentialId?: string): Promise<MCPTool[]>
  authorizeConnector(id: string, name: string, credentialId?: string, etag?: string): Promise<ConnectorAuthorization>
  getConnectorAuthorization(id: string): Promise<ConnectorAuthorizationStatus>
}

export const useSettings = create<SettingsState>((set, get) => {
  let generation = 0
  let resourceSave: Promise<void> = Promise.resolve()
  const sessionSaves = new Map<string, Promise<void>>()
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
    if (!(get().config && get().config!.viewRevision > response.config.viewRevision)) set({ config: response.config, error: null, needsRestart: get().needsRestart || restart })
    return response.result
  }
  const apply = async (method: string, params: unknown, restart = false) => {
    const current = generation
    const agent = await connect()
    if (current !== generation) throw new Error('Account changed')
    const config = await agent.request<ConfigView>(method, params)
    if (current !== generation) throw new Error('Account changed')
    if (!(get().config && get().config!.viewRevision > config.viewRevision)) set({ config, error: null, needsRestart: get().needsRestart || restart })
  }
  const changeResources = (change: (prefs: ResourcePreferences) => ResourcePreferences) => {
    const current = generation
    const task = resourceSave.catch(() => {}).then(async () => {
      if (current !== generation) throw new Error('Account changed')
      const prefs = get().config?.resourcePreferences
      if (!prefs) throw new Error('Resource configuration is not loaded')
      await apply('_monkeyai/resources/preferences/set', change(prefs))
    })
    resourceSave = task
    return task
  }
  const changeSessionResource = (sessionId: string, change: ResourcePreferenceChange): Promise<void> => {
    const current = generation
    const task = (sessionSaves.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (current !== generation) throw new Error('Account changed')
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const state = await agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId, change })
      if (current !== generation) throw new Error('Account changed')
      get().receiveResources(state)
    }).finally(() => { if (sessionSaves.get(sessionId) === task) sessionSaves.delete(sessionId) })
    sessionSaves.set(sessionId, task)
    return task
  }
  return {
    getSkillCommands: async sessionId => {
      const current = generation
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const commands = await agent.request<SkillCommand[]>('_monkeyai/session/skills', { sessionId })
      if (current !== generation) throw new Error('Account changed')
      return commands
    },
    setSessionResourceEnabled: (sessionId, id, enabled) => changeSessionResource(sessionId, { kind: 'resource', id, enabled }),
    setSessionToolEnabled: (sessionId, server, name, enabled) => changeSessionResource(sessionId, { kind: 'mcp_tool', server, name, enabled }),
    setSessionBuiltinToolEnabled: (sessionId, name, enabled) => changeSessionResource(sessionId, { kind: 'builtin_tool', name, enabled }),
    sessionResources: {},
    receiveResources: (value) => set(state => {
      const previous = state.sessionResources[value.sessionId]
      if (previous && previous.instance > value.instance) return {}
      const snapshot = previous?.instance === value.instance && previous.snapshot && value.snapshot && previous.snapshot.state_version > value.snapshot.state_version ? previous.snapshot : value.snapshot
      const newerPreferences = previous && previous.preferencesRevision > value.preferencesRevision
      return { sessionResources: { ...state.sessionResources, [value.sessionId]: { ...value, snapshot,
        preferences: newerPreferences ? previous.preferences : value.preferences,
        preferencesRevision: newerPreferences ? previous.preferencesRevision : value.preferencesRevision } } }
    }),
    loadResources: async sessionId => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return
      const value = await agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId })
      if (current === generation) get().receiveResources(value)
    },
    setResourceEnabled: (id, enabled) => changeResources(p => ({ ...p, enabled: { ...p.enabled, [id]: enabled } })),
    setToolEnabled: (server, name, enabled) => changeResources(p => ({ ...p, tool_states: { ...p.tool_states, [server]: { ...p.tool_states[server], [name]: enabled } } })),
    setBuiltinToolEnabled: (name, enabled) => changeResources(p => ({ ...p, builtin_tools: {
      whitelist: enabled && p.builtin_tools.whitelist?.length ? [...new Set([...p.builtin_tools.whitelist, name])] : p.builtin_tools.whitelist,
      blacklist: enabled ? (p.builtin_tools.blacklist ?? []).filter(n => n !== name) : [...new Set([...(p.builtin_tools.blacklist ?? []), name])],
    } })),
    config: null,
    status: null,
    loading: false,
    error: null,
    needsRestart: false,
    getResource: (kind, id) => query('get', { kind, id }),
    saveResource: (kind, input, id, etag) => mutate('save', { kind, input, id, etag }),
    deleteResource: (kind, id, etag) => mutate('delete', { kind, id, etag }),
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
    listCredentials: id => query('connectors/credentials', { id }),
    getCredential: (id, credentialId) => query('connectors/credentials/get', { id, credentialId }),
    createCredential: (id, input) => mutate('connectors/credentials/create', { id, input }),
    updateCredential: (id, credentialId, input, etag) => mutate('connectors/credentials/update', { id, credentialId, input, etag }),
    revokeCredential: (id, credentialId, etag) => mutate('connectors/credentials/revoke', { id, credentialId, etag }),
    setSessionCredential: (sessionId, connectorId, credentialId) => changeSessionResource(sessionId, { kind: 'connector_credential', connectorId, credentialId }),
    testConnector: (id, credentialId) => mutate('connectors/test', { id, credentialId }),
    getConnectorTools: (id, credentialId) => query('connectors/tools', { id, credentialId }),
    authorizeConnector: (id, name, credentialId, etag) => query('connectors/authorize', { id, name, credentialId, etag }),
    getConnectorAuthorization: async (id) => {
      const current = generation
      const result = await query<ConnectorAuthorizationStatus>('connectors/authorization', { id })
      if (current !== generation) throw new Error('Account changed')
      if (result.status === 'succeeded') await get().syncNow()
      return result
    },

    reset: () => {
      generation++
      resourceSave = Promise.resolve()
      sessionSaves.clear()
      set({ config: null, status: null, loading: false, error: null, needsRestart: false, sessionResources: {} })
    },
    load: async () => {
      const current = generation
      set({ loading: true })
      try {
        const agent = await connect()
        const [config, status] = await Promise.all([agent.request<ConfigView>('_monkeyai/config/get', {}), agent.request<RuntimeStatus>('_monkeyai/runtime/status', {})])
        if (current === generation) set({ config: get().config && get().config!.viewRevision > config.viewRevision ? get().config : config, status, loading: false, error: null })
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
    saveMcp: (servers) => apply('_monkeyai/config/mcp/set', { servers }),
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
