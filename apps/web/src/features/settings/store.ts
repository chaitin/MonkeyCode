/**
 * [INPUT]: 依赖 ACP 及连接能力、控制端账号代理、持久操作、资源数据通道和执行设备返回的配置视图。
 * [OUTPUT]: 封装本机模型请求日志开关与按会话定位，诊断读取保留期间已确认的开关；提供独立的摘要展示和生成偏好；投影当前运行时的账号恢复动作；导出 useSettings 与含各用途默认模型的配置类型；专家切换后按配置修订优先采用资源快照；头像保存及 ZIP 导入分别校验 runtime 能力，账号图片读取保留实际版本；封装设置查询、默认知识库、默认目标预算与凭证记忆写入。 专家 ZIP 预检与提交传递同一组受限依赖类型，进度按请求和账号分发。资源增删改确认后在后台读取执行设备快照，首份连接器凭证完成后核对目录。账号代理变更仅同步受影响的资源目录。旧 runtime 缺少逐项分享回执时回读有效授权。
 * [POS]: 设置数据入口；知识库共享与接收者搜索走账号代理，不依赖执行设备；账号授权与执行配置分别路由，配置读取与本机诊断独立。首次读取后接收变更通知，回执与通知共用满足修订的配置读取，按单项写入设备默认值，与凭证记忆在当前窗口按序提交，按回执修订拒绝旧配置，丢弃跨账号响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { EditDetail, EditVersion } from '@monkeyai/protocol/resource-reviews'
import { create } from 'zustand'
import { connect, type ClientContext } from '@/services/acp'
import { host, windowTarget } from '@/services/host'
import { requestAccount } from '@/services/account'
import type { ModelSaveReceipt } from '@monkeyai/protocol/models'
import { isAccountRequestMethod } from '@monkeyai/host-bridge'
import { clientConfigReads } from '@/services/acp/config-reads'
import { clientResourceSupport } from '@/services/acp/resource-support'
import { configReadRevision, isConfigResourceRead, ErrorCode, type ConfigReadReference } from '@monkeyai/protocol'
import { errorMessage } from '@/shared/errors'
import { isResourceWriteRequest, type ResourceApprovalReceipt, type ResourceWriteReceipt } from '@monkeyai/protocol'
import { requestWithRecovery, acknowledgeOperation } from '@/services/acp/operations'

import { connectorServerKey, type GoalPreferences } from '@monkeyai/protocol'
import type { CapabilityAvailability, ConfigStatus, DefaultResourceChange, ConversationRule, CreateUserModelInput, DiscoverModelsInput, DiscoverModelsResult, DiscoveredModel, ExpertSummary, LocalExpertDefinition, ModelCreateResult, ModelListing, ModelTestRequest, ModelTestResult, ModelThinking, TextModelProtocol, ResourceOwnership, ResourcePreferences, ResourcePreferenceChange, RemovedSkill, SessionResourceState, ToolFilter, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
import type {
  ConnectorAuthorization,
  ConnectorAuthorizationStatus,
  ConnectorTestResult,
  ManagedResources,
  ManagedResourceType,
  ExpertDependencyKind,
  MCPGateway,
  MCPTool,
  ResourceDetail,
  ResourceInputs,
  ShareableResourceType,
  GroupSummary,
  ResourceRecipients,
  ShareTargets,
  ResourceShareResult,
  SkillManifest,
  SkillContent,
  SkillTags,
  LocalizedText,
  ResourceImageKind,
  ResourceImage,
  ResourceTag,
  ResourceTags,
  SkillPackageState,
  SkillCatalogItem,
  SkillImportSource,
  AgentConnector,
  ConnectorCredential,
  CredentialDetail,
  CredentialInput,
  CredentialPatch,
  ExpertDetailsView,
  ExpertImportPreview,
  ExpertImportProgress,
  ExpertImportResult,
  UserSkill,
  LocalMcpTestResult,
} from '@monkeyai/protocol'
export type { ModelListing, UserModel, UserModelInput } from '@monkeyai/protocol'
export type ModelType = TextModelProtocol

// 模型目录是运行时内存中的服务端视图；个人编辑操作直接请求服务端。
export interface McpServer extends ResourceOwnership {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  tls_insecure_skip_verify?: boolean
  headers?: Record<string, string>
  enabled?: boolean
  tool_states?: Record<string, boolean>
  tool_filter?: ToolFilter
  /** 引擎里的服务名：名字只含字母、数字、_、- 时就是名字，否则由运行时派生；只用于对齐会话快照与工具调用 */
  runtimeName?: string
  /** 运行时不回传已保存的 headers / env 值，只列出磁盘上有值的键；保存时空值表示保留、缺失表示删除 */
  maskedKeys?: { headers?: string[]; env?: string[] }
}

export interface Expert extends LocalExpertDefinition, ResourceOwnership, LocalizedText {
  source: 'user' | 'server' | 'builtin'
  avatar_path?: string
}

export interface SkillInfo extends ResourceOwnership {
  id: string
  name: string
  description: string
  path: string
}

export interface ServerResource extends ResourceOwnership, LocalizedText {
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
export type ServerSkill = SkillCatalogItem
export interface ServerExpert extends ServerResource {
  available: boolean
  /** 设备已准备好清单和依赖包；仍需根据编译结果判断能否运行。 */
  prepared?: boolean
  issues: unknown[]
  prompt: string
  default_model_id: string
  skills: string[]
  tags?: ResourceTag[]
  /** 有头像时为服务端读取路径（带 ?v= 摘要）；经 getResourceImage 取图 */
  avatar_path?: string
}
/** runtimeName 是引擎里的服务名，只用于对齐会话快照与工具调用；资源选择按 connectorServerKey(id) 记 */
export interface ServerConnector extends AgentConnector { runtimeName: string }

export interface ConfigView {
  accountRecovery?: '' | 'retry' | 'sign_in'
  skillPackages?: SkillPackageState[]
  resourceSyncStatus?: Record<string, { state: string; error: string | null }>
  /** 在线能力是否生效；auto 的能力装进每个会话，它的服务出现在工具选择里 */
  capabilities?: Record<string, CapabilityAvailability>
  viewRevision: number
  accountResourceWrites?: boolean
  defaultResourceChanges?: boolean
  resourcePreferences: ResourcePreferences
  resourceSkills: (ResourceOwnership & LocalizedText & { id: string; name: string; description: string; version: string; enabled: boolean; commandName?: string; invokable?: boolean; error?: string })[]
  resourceRules: ConversationRule[]
  rulesReady: boolean
  expertIssues: Record<string, string>
  /** 本机专家引用、但目录同步后确认已不存在的技能 */
  expertMissingSkills?: Record<string, RemovedSkill[]>
  expertSummaries: ExpertSummary[]
  models: {
    default_model_id: string
    default_image_model_id?: string
    default_video_model_id?: string
    all: ModelListing[]
    thinking: Record<string, ModelThinking>
    status: ConfigStatus | null
  }
  mcp: McpServer[]
  /** 我的规则正文 */
  rules: string
  /** 服务器返回的团队、自有或与我共享的资源，只读 */
  server: { rules: ServerRule[]; skills: ServerSkill[]; experts: ServerExpert[]; connectors: ServerConnector[] }
  workspace: { additional_directories: string[]; last_workspace: string }
  /** 保留旧显示字段；生成偏好即时更新当前会话，并用于新建和恢复会话 */
  display: { tool_summaries: boolean; tool_use_summaries?: boolean }
  goals?: GoalPreferences | null
  experts: Expert[]
  skills: SkillInfo[]
  skillsDir: string
  engineDir: string
}

interface RequestLoggingStatus { enabled: boolean; error?: string }

export interface RuntimeStatus {
  requestLogging?: RequestLoggingStatus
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
  approval_id?: string
  path: string
  name: string
  error: string | null
}

interface SettingsState {
  confirmSessionSkills(sessionId: string, ids: string[]): Promise<void>
  setSessionKnowledgeBases(sessionId: string, ids: string[]): Promise<void>
  skillPackages: Record<string, SkillPackageState>
  receiveSkillPackages(items: SkillPackageState[]): void
  setSessionResourceEnabled(sessionId: string, id: string, enabled: boolean): Promise<void>
  setSessionToolEnabled(sessionId: string, server: string, name: string, enabled: boolean): Promise<void>
  setSessionBuiltinToolEnabled(sessionId: string, name: string, enabled: boolean): Promise<void>
  sessionResources: Record<string, SessionResourceState>
  receiveResources(state: SessionResourceState): void
  loadResources(sessionId: string): Promise<void>
  setResourceEnabled(id: string, enabled: boolean): Promise<void>
  setKnowledgeBaseEnabled(id: string, enabled: boolean): Promise<void>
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
  onConfigChanged(): void
  loadStatus(): Promise<void>
  getRequestLogging(sessionId?: string): Promise<RequestLoggingStatus & { path?: string }>
  setRequestLogging(enabled: boolean): Promise<void>
  getModel(id: string): Promise<UserModel>
  searchUsers(query: string): Promise<UserSummary[]>
  /** 空关键词列出全部分组，limit 仅用于搜索；旧服务端不支持列表时以 data.reason=group_list_unsupported 拒绝 */
  searchGroups(query: string, limit?: number): Promise<GroupSummary[]>
  saveModel(input: UserModelInput, id?: string, draftApprovalId?: string): Promise<ModelSaveReceipt | void>
  /** 用填写的接入信息向服务商拉取可选型号；密钥只用于本次请求 */
  discoverModels(input: DiscoverModelsInput): Promise<DiscoveredModel[]>
  /** 批量新建，逐条返回结果；服务端已建成的不回滚 */
  createModels(inputs: CreateUserModelInput[]): Promise<ModelCreateResult[]>
  /** 向服务商试发一次最小请求；调不通也是正常返回，带分类原因 */
  testModel(input: ModelTestRequest): Promise<ModelTestResult>
  deleteModel(id: string): Promise<void>
  rememberThinking(model: string, thinking: ModelThinking | null): Promise<void>
  saveMcp(servers: McpServer[]): Promise<void>
  /** 按给定配置连一次并列出工具，不保存；视图里空值的 header/env 由运行时用已保存的值补齐 */
  testMcp(server: McpServer): Promise<LocalMcpTestResult>
  saveDisplay(patch: { tool_summaries?: boolean; tool_use_summaries?: boolean }): Promise<void>
  saveGoals(preferences: GoalPreferences): Promise<void>
  saveExperts(experts: Omit<Expert, 'source'>[]): Promise<void>
  syncNow(kind?: ManagedResourceType | 'model'): Promise<void>
  refreshConnectors(): Promise<void>
  restartEngine(): Promise<void>
  getResource<K extends ManagedResourceType>(kind: K, id: string, forEdit?: boolean): Promise<EditDetail<ManagedResources[K]>>
  saveResource<K extends ManagedResourceType>(kind: K, input: ResourceInputs[K], id?: string, version?: EditVersion, refresh?: 'afterCredential'): Promise<ResourceApprovalReceipt | ResourceDetail<ManagedResources[K]> | (K extends 'connector' ? never : ResourceWriteReceipt)>
  deleteResource(kind: ManagedResourceType, id: string, etag: string): Promise<void>
  getSkillManifest(id: string): Promise<SkillManifest>
  getExpertDetails(id: string, builtin?: boolean): Promise<ExpertDetailsView>
  getSkillContent(id: string): Promise<SkillContent>
  getSkillTags(): Promise<SkillTags>
  getExpertTags(): Promise<ResourceTags>
  getConnectorTags(): Promise<ResourceTags>
  /** 资源图片及实际读取路径；runtime 按目录 id 带凭证读取，旧响应可缺路径。 */
  getResourceImage(kind: ResourceImageKind, id: string, expectedPath?: string): Promise<ResourceImage>
  prepareSkill(id: string): Promise<void>
  retrySkill(id: string): Promise<void>
  uploadSkill(path: string, id?: string, etag?: string): Promise<ResourceDetail<UserSkill> | ResourceApprovalReceipt>
  discoverSkills(paths: string[]): Promise<SkillImportSource[]>
  discoverExpert(path: string, reuseOnly?: ExpertDependencyKind[]): Promise<ExpertImportPreview>
  importExpert(path: string, sha256: string, connectors: Record<string, string>, hasAvatar?: boolean, onProgress?: (value: ExpertImportProgress) => void, knowledgeBases?: Record<string,string>, reuseOnly?: ExpertDependencyKind[]): Promise<ExpertImportResult>
  importSkills(sources: SkillImportSource[], onProgress?: (progress: SkillImportProgress) => void): Promise<SkillImportResult[]>
  createSkill(input: { name: string; description: string; content: string }): Promise<ResourceDetail<UserSkill> | ResourceApprovalReceipt | ResourceWriteReceipt>
  getRecipients(kind: ShareableResourceType, id: string): Promise<ResourceRecipients>
  shareResource(kind: ShareableResourceType, id: string, targets: ShareTargets, remove?: boolean): Promise<ResourceShareResult | void>
  listCredentials(id: string): Promise<ConnectorCredential[]>
  getCredential(id: string, credentialId: string): Promise<CredentialDetail>
  createCredential(id: string, input: CredentialInput, refresh?: 'background'): Promise<CredentialDetail>
  updateCredential(id: string, credentialId: string, input: CredentialPatch, etag: string): Promise<CredentialDetail>
  revokeCredential(id: string, credentialId: string, etag: string): Promise<void>
  setSessionCredential(sessionId: string, connectorId: string, credentialId: string): Promise<void>
  rememberConnectorCredential(connectorId: string, credentialId: string): Promise<void>
  testConnector(id: string, credentialId?: string): Promise<ConnectorTestResult>
  getConnectorTools(id: string, credentialId?: string): Promise<MCPTool[]>
  authorizeConnector(id: string, name: string, credentialId?: string, etag?: string): Promise<ConnectorAuthorization>
  getConnectorAuthorization(id: string): Promise<ConnectorAuthorizationStatus>
}

export const useSettings = create<SettingsState>((set, get) => {
  let generation = 0
  let statusRead = 0
  let configTask: Promise<void> | null = null
  let configObserved = false
  let configWanted = false
  let requestedRevision = 0
  let configMinimum: number | undefined
  let resourceSave: Promise<void> = Promise.resolve()
  const sessionSaves = new Map<string, Promise<void>>()

  // 账号作用域的运行时请求：记下发起时的纪元，连接和响应回来后纪元变了就作废，
  // 不让旧账号的结果落到新账号的视图里。所有方法共用这一处守卫。
  const STALE = 'Account changed'
  const isStale = (error: unknown) => error instanceof Error && error.message === STALE
  const scoped = async <T>(run: (agent: ClientContext) => Promise<T>): Promise<T> => {
    const current = generation
    const agent = await connect()
    if (current !== generation) throw new Error(STALE)
    try {
      const result = await run(agent)
      if (current !== generation) throw new Error(STALE)
      return result
    } catch (error) {
      throw current !== generation ? new Error(STALE) : error
    }
  }
  /** 作废的结果对界面没有意义时静默丢弃，其它错误照常抛出 */
  const attempt = <T>(run: (agent: ClientContext) => Promise<T>, fallback: T): Promise<T> =>
    scoped(run).catch((error) => (isStale(error) ? fallback : Promise.reject(error)))
  const scopedAccount = async <T>(method: string, params: unknown): Promise<T> => {
    const current = generation
    try {
      const result = await requestAccount<T>(method, params)
      if (current !== generation) throw new Error(STALE)
      return result
    } catch (error) {
      throw current !== generation ? new Error(STALE) : error
    }
  }
  /** 只在没被新的视图版本超过时替换配置 */
  const acceptConfig = (config: ConfigView, restart = false) => {
    if (configMinimum !== undefined && config.viewRevision < configMinimum) return
    const current = get().config
    if (current && current.viewRevision > config.viewRevision) return
    set({ config, error: null, needsRestart: get().needsRestart || restart })
    get().receiveSkillPackages(config.skillPackages ?? [])
  }

  // 通知没有版本，读取期间的新通知需要再读。写入回执只要求快照达到指定版本。
  const loadConfig = (revision?: number): Promise<void> => {
    configObserved = true
    if (revision === undefined) configWanted = true
    else {
      if ((get().config?.viewRevision ?? -1) >= revision) return Promise.resolve()
      requestedRevision = Math.max(requestedRevision, revision)
    }
    if (configTask) return configTask
    const epoch = generation
    const task = (async () => {
      try {
        do {
          configWanted = false
          requestedRevision = 0
          const minimum = configMinimum ?? 0
          try {
            const config = await scoped(agent => clientConfigReads.read<ConfigView>(agent, minimum))
            if (generation !== epoch) return
            acceptConfig(config)
            if (requestedRevision > config.viewRevision) configWanted = true
          } catch (err) {
            if (generation !== epoch) return
            if (!isStale(err)) set({ error: errorMessage(err) })
            if (requestedRevision > minimum) configWanted = true
          }
        } while (configWanted && generation === epoch)
      } finally {
        if (generation === epoch) {
          configTask = null
          set({ loading: false })
        }
      }
    })()
    configTask = task
    set({ loading: true })
    return task
  }

  // 变更回执已经确认成功；显示视图读取失败独立报告，不能让调用方重发变更。
  const acceptReply = async (value: ConfigView | ConfigReadReference, restart: boolean, epoch: number, background = false): Promise<void> => {
    if (generation !== epoch) throw new Error(STALE)
    const revision = configReadRevision(value)
    if (revision === undefined) { acceptConfig(value as ConfigView, restart); return }
    configMinimum = Math.max(configMinimum ?? 0, revision)
    if (restart) set({ needsRestart: true })
    const read = loadConfig(revision)
    if (background) return
    await read
    if (generation !== epoch) throw new Error(STALE)
  }

  const usesController = () => windowTarget?.()?.transport === 'relay' && host?.kind === 'electron' && Boolean(host.accountRequest)
  const readResource = <T>(method: string, params: unknown): Promise<T> =>
    usesController() && isAccountRequestMethod(method)
      ? scopedAccount<T>(method, params)
      : scoped(agent => clientConfigReads.request<T>(agent, method, params))

  const query = <T>(method: string, params: unknown, beforeSend?: (agent: ClientContext) => void): Promise<T> => {
    const name = '_monkeyai/resources/' + method
    let request: Promise<T>
    if (isConfigResourceRead(name)) {
      request = readResource<T>(name, params)
    } else if (isAccountRequestMethod(name) && (windowTarget?.()?.transport === 'relay' || (params as { kind?: string })?.kind === 'kb')) {
      request = scopedAccount<T>(name, params)
    } else {
      request = scoped(agent => {
        beforeSend?.(agent)
        clientResourceSupport.assertWrite(agent, name, params)
        return agent.request<T>(name, params)
      })
    }
    return request.catch((error) => {
      if (isStale(error)) throw error
      // ACP 将普通异常的安全描述放在 data.details，保留 412 等可处理的错误。
      const details = (error as { data?: { details?: unknown } } | null)?.data?.details
      throw typeof details === 'string' ? new Error(details) : error
    })
  }
  const mutate = async <T>(method: string, params: Record<string, unknown>, restart = false, beforeSend?: (agent: ClientContext) => void, refresh?: 'background' | 'afterCredential'): Promise<T> => {
    const epoch = generation
    const name = '_monkeyai/resources/' + method
    if (windowTarget?.()?.transport === 'relay' && isResourceWriteRequest(name, params)) {
      const receipt = await scoped(agent => {
        beforeSend?.(agent)
        clientResourceSupport.assertWrite(agent, name, params)
        return requestWithRecovery<ResourceWriteReceipt>(agent, name, params as Record<string, unknown>)
      })
      if (epoch !== generation) throw new Error(STALE)
      await acknowledgeOperation(receipt)
      if (epoch !== generation) throw new Error(STALE)
      // 目标设备已确认文本写入，目录由该设备核对，控制端只读配置快照。
      void get().load()
      return receipt as T
    }
    const response = await query<{ result: T; config: ConfigView | ConfigReadReference }>(method, refresh ? { ...params, _meta: { catalogRefresh: refresh } } : params, beforeSend)
    if (refresh === 'afterCredential') {
      if (epoch !== generation) throw new Error(STALE)
      return response.result
    }
    // 知识库独立分页，授权摘要由分区刷新；共享成功无需读取执行设备的配置。
    if (method === 'share' && (params as { kind?: string })?.kind === 'kb') return response.result
    if (method === 'delete' && (params as { kind: string }).kind === 'rule') {
      const revision = configReadRevision(response.config)
      if (revision !== undefined) {
        if (epoch !== generation) throw new Error(STALE)
        configMinimum = Math.max(configMinimum ?? 0, revision)
        const { id } = params as { id: string }
        set(({ config }) => {
          if (!config || config.viewRevision > revision) return {}
          return { config: { ...config,
            server: { ...config.server, rules: (config.server.rules ?? []).filter(rule => rule.id !== id) },
            resourceRules: (config.resourceRules ?? []).filter(rule => rule.referenceId !== id),
          } }
        })
        void loadConfig(revision)
        return response.result
      }
    }
    if (windowTarget?.()?.transport === 'relay' && isAccountRequestMethod(name)) {
      // 账号写入回执里的配置来自本机代理，不能覆盖目标设备的执行配置。
      if (epoch !== generation) throw new Error(STALE)
      const kind = method === 'share' ? (params as { kind: ShareableResourceType }).kind : 'connector'
      const task = reconcileKind(kind, epoch)
      if (!refresh) await task
      if (epoch !== generation) throw new Error(STALE)
      return response.result
    }
    await acceptReply(response.config, restart, epoch, Boolean(refresh))
    return response.result
  }
  const apply = async (method: string, params: object, restart = false, background = false) => {
    const epoch = generation
    await acceptReply(await scoped((agent) => agent.request<ConfigView | ConfigReadReference>(method, background ? { ...params, _meta: { catalogRefresh: 'background' } } : params)), restart, epoch, background)
    // 同步目录是读取流程，调用方必须取得新视图后才能继续凭证或目录操作。
    if (method === '_monkeyai/config/sync' && configMinimum !== undefined && (get().config?.viewRevision ?? -1) < configMinimum) throw new Error(get().error ?? ErrorCode.configReadFailed)
  }
  const refreshKind = async (kind: ShareableResourceType) => {
    await apply('_monkeyai/config/sync', { kind })
    const config = get().config
    const error = kind === 'model' ? config?.models.status?.error : config?.resourceSyncStatus?.[kind + 's']?.error
    if (error) throw new Error(error)
  }
  const reconcileKind = async (kind: ShareableResourceType, epoch: number) => {
    if (epoch !== generation) return
    try { await refreshKind(kind) } catch (error) { if (epoch === generation) set({ error: errorMessage(error) }) }
  }
  const saveResourcePreference = (save: () => Promise<void>) => {
    const current = generation
    const task = resourceSave.catch(() => {}).then(async () => {
      if (current !== generation) throw new Error(STALE)
      await save()
    })
    resourceSave = task
    return task
  }
  const changeResources = (change: DefaultResourceChange) =>
    saveResourcePreference(async () => {
      if (!get().config?.defaultResourceChanges) throw new Error(ErrorCode.defaultResourceChangesUnavailable)
      await apply('_monkeyai/resources/preferences/change', { change })
    })
  const changeSessionResource = (sessionId: string, change: ResourcePreferenceChange): Promise<void> => {
    const current = generation
    const expectedRevision = get().sessionResources[sessionId]?.configurationRevision ?? 0
    const task = (sessionSaves.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (current !== generation) throw new Error(STALE)
      try {
        get().receiveResources(await scoped((agent) => agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId, change, _meta: { expectedRevision } })))
      } catch (error) {
        if (current === generation && errorMessage(error) === ErrorCode.configurationConflict) {
          try { get().receiveResources(await scoped(agent => agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId }))) } catch { /* 保留冲突错误，不重放写入。 */ }
        }
        throw error
      }
    }).finally(() => { if (sessionSaves.get(sessionId) === task) sessionSaves.delete(sessionId) })
    sessionSaves.set(sessionId, task)
    return task
  }
  return {
    confirmSessionSkills: (sessionId, ids) => changeSessionResource(sessionId, { kind: 'skill_selection', ids }),
    setSessionKnowledgeBases: (sessionId, ids) => changeSessionResource(sessionId, { kind: 'knowledge_selection', ids }),
    skillPackages: {},
    receiveSkillPackages: items => set(state => {
      const next = { ...state.skillPackages }
      for (const item of items) if (!next[item.resourceId] || next[item.resourceId].stateVersion < item.stateVersion) next[item.resourceId] = item
      return { skillPackages: next }
    }),
    setSessionResourceEnabled: (sessionId, id, enabled) => changeSessionResource(sessionId, { kind: 'resource', id, enabled }),
    setSessionToolEnabled: (sessionId, server, name, enabled) => changeSessionResource(sessionId, { kind: 'mcp_tool', server, name, enabled }),
    setSessionBuiltinToolEnabled: (sessionId, name, enabled) => changeSessionResource(sessionId, { kind: 'builtin_tool', name, enabled }),
    sessionResources: {},
    receiveResources: (value) => set(state => {
      const previous = state.sessionResources[value.sessionId]
      if (previous && (previous.instance > value.instance || (previous.configurationRevision ?? 0) > (value.configurationRevision ?? 0))) return {}
      const snapshot = previous?.instance === value.instance && previous.snapshot && value.snapshot && (previous.snapshot.revision > value.snapshot.revision || (previous.snapshot.revision === value.snapshot.revision && previous.snapshot.state_version > value.snapshot.state_version)) ? previous.snapshot : value.snapshot
      const newerPreferences = previous && previous.preferencesRevision > value.preferencesRevision
      return { sessionResources: { ...state.sessionResources, [value.sessionId]: { ...value, snapshot,
        preferences: newerPreferences ? previous.preferences : value.preferences,
        preferencesRevision: newerPreferences ? previous.preferencesRevision : value.preferencesRevision } } }
    }),
    loadResources: async sessionId => {
      const value = await attempt((agent) => agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId }), null)
      if (value) get().receiveResources(value)
    },
    setResourceEnabled: (id, enabled) => changeResources({ kind: 'resource', id, enabled }),
    setKnowledgeBaseEnabled: (id, enabled) => changeResources({ kind: 'knowledge_base', id, enabled }),
    setToolEnabled: (server, name, enabled) => changeResources({ kind: 'mcp_tool', server, name, enabled }),
    setBuiltinToolEnabled: (name, enabled) => changeResources({ kind: 'builtin_tool', name, enabled }),
    config: null,
    status: null,
    loading: false,
    error: null,
    needsRestart: false,
    getResource: (kind, id, forEdit) => query('get', { kind, id, ...(forEdit && { forEdit }) }),
    saveResource: (kind, input, id, version, refresh) => mutate('save', { kind, input, id, ...(typeof version === 'object' ? version : { etag: version }) }, false, undefined, refresh ?? 'background'),
    deleteResource: (kind, id, etag) => mutate('delete', { kind, id, etag }, false, undefined, 'background'),
    getSkillManifest: (id) => query('skills/manifest', { id }),
    getExpertDetails: (id, builtin) => {
      const source = get().config?.experts.find(expert => expert.id === id)?.source
      // 内置包在执行设备上；远程桌面的账号代理不能代读。
      return (source ? source === 'builtin' : builtin)
        ? scoped(agent => clientConfigReads.request<ExpertDetailsView>(agent, '_monkeyai/resources/experts/details', { id }))
        : query('experts/details', { id })
    },
    getSkillContent: (id) => query('skills/content', { id }),
    getSkillTags: () => query('skills/tags', {}),
    getExpertTags: () => query('experts/tags', {}),
    getConnectorTags: () => query('connectors/tags', {}),
    getResourceImage: (kind, id, expectedPath) => query<ResourceImage>('image', { kind, id, ...(expectedPath && usesController() ? { expectedPath } : {}) }),
    prepareSkill: id => query('skills/prepare', { id }),
    retrySkill: id => query('skills/retry', { id }),
    uploadSkill: (path, id, etag) => mutate('skills/import', { path, id, etag }, false, undefined, 'background'),
    discoverSkills: (paths) => query('skills/discover', { paths }),
    discoverExpert: async (path, reuseOnly) => {
      if (windowTarget?.()?.transport === 'relay') throw new Error('expert_import_local_only')
      return query('experts/discover', { path, ...(reuseOnly?.length && { reuseOnly }) })
    },
    importExpert: async (path, sha256, connectors, hasAvatar = false, onProgress, knowledgeBases, reuseOnly) => {
      if (windowTarget?.()?.transport === 'relay') throw new Error('expert_import_local_only')
      const epoch = generation
      const progressId = onProgress ? crypto.randomUUID() : undefined
      let unwatch: (() => void) | undefined
      try {
        return await mutate('experts/import', { path, sha256, connectors, ...(reuseOnly?.length && { reuseOnly }), ...(knowledgeBases && Object.keys(knowledgeBases).length ? {knowledgeBases} : {}), ...(progressId && { progressId }) }, false, agent => {
          if (hasAvatar) clientResourceSupport.assertExpertImportAvatar(agent)
          if (progressId && onProgress) unwatch = clientResourceSupport.watchImport(progressId, value => {
            if (epoch === generation) onProgress(value)
          })
        })
      } finally { unwatch?.() }
    },
    importSkills: async (sources, onProgress) => {
      const current = generation
      const results: SkillImportResult[] = []
      for (const source of sources) {
        if (current !== generation) throw new Error(STALE)
        onProgress?.({ completed: results.length, total: sources.length, current: source.skillName ?? source.name, currentPath: source.path, results: [...results] })
        let error = source.error ?? null
        let approval: string | undefined
        if (!error) {
          try {
            const receipt = await get().uploadSkill(source.path)
            if (receipt && 'approval_id' in receipt) approval = receipt.approval_id
          } catch (err) {
            if (current !== generation || isStale(err)) throw new Error(STALE)
            // 原因码可附带服务端已净化的拒绝摘要，保留完整原因交给共享文案映射。
            const reason = (err as { data?: { reason?: unknown } } | null)?.data?.reason
            error = typeof reason === 'string' ? reason : err instanceof Error ? err.message : String(err)
          }
        }
        results.push({ path: source.path, name: source.skillName ?? source.name, error, ...(approval && { approval_id: approval }) })
      }
      if (current !== generation) throw new Error(STALE)
      onProgress?.({ completed: results.length, total: sources.length, results: [...results] })
      return results
    },
    createSkill: (input) => mutate('skills/create', input, false, undefined, 'background'),
    getRecipients: (kind, id) => query('recipients', { kind, id }),
    shareResource: async (kind, id, targets, remove = false) => {
      const epoch = generation
      const receipt = await mutate<ResourceShareResult | undefined>('share', { kind, id, ...targets, remove })
      if (epoch !== generation) throw new Error(STALE)
      if (remove || receipt?.results) return receipt
      // 旧 runtime 丢弃分享响应正文。只回读有效授权，不重放写入。
      let grants: ResourceRecipients | undefined
      try { grants = await get().getRecipients(kind, id) } catch { /* 无法确认的对象保留未确认状态。 */ }
      if (epoch !== generation) throw new Error(STALE)
      const results = (['user', 'group'] as const).flatMap(type => {
        const confirmed = new Set((type === 'user' ? grants?.users : grants?.groups)?.map(item => item.id))
        const ids = type === 'user' ? targets.user_ids : targets.group_ids
        return (ids ?? []).map(subject_id => ({
          resource_type: kind, resource_id: id, subject_type: type, subject_id,
          status: confirmed.has(subject_id) ? 'effective' as const : 'unconfirmed' as const,
        }))
      })
      return { ...receipt, results }
    },
    listCredentials: id => query('connectors/credentials', { id }),
    getCredential: (id, credentialId) => query('connectors/credentials/get', { id, credentialId }),
    createCredential: async (id, input, refresh) => {
      const epoch = generation
      try { return await mutate<CredentialDetail>('connectors/credentials/create', { id, input }, false, undefined, refresh) }
      catch (error) {
        // 定义已经保存；凭证失败时仍发布该连接器，用户可按原 ID 补凭证。
        if (refresh) void reconcileKind('connector', epoch)
        throw error
      }
    },
    updateCredential: (id, credentialId, input, etag) => mutate('connectors/credentials/update', { id, credentialId, input, etag }),
    revokeCredential: (id, credentialId, etag) => mutate('connectors/credentials/revoke', { id, credentialId, etag }),
    setSessionCredential: (sessionId, connectorId, credentialId) => changeSessionResource(sessionId, { kind: 'connector_credential', connectorId, credentialId }),
    rememberConnectorCredential: (connectorId, credentialId) => saveResourcePreference(async () => {
      const saved = await scoped(agent => agent.request<{ connectorId: string; credentialId: string; viewRevision: number }>('_monkeyai/preferences/connector-credential/set', { connectorId, credentialId }))
      configMinimum = Math.max(configMinimum ?? 0, saved.viewRevision)
      set(({ config }) => {
        if (!config || config.viewRevision > saved.viewRevision) return {}
        const prefs = config.resourcePreferences, toolStates = { ...prefs.tool_states }
        if (prefs.connector_bindings[saved.connectorId] !== saved.credentialId) delete toolStates[connectorServerKey(saved.connectorId)]
        return { config: { ...config, resourcePreferences: { ...prefs, tool_states: toolStates,
          connector_bindings: { ...prefs.connector_bindings, [saved.connectorId]: saved.credentialId } } } }
      })
    }),
    testConnector: (id, credentialId) => mutate('connectors/test', { id, credentialId }),
    getConnectorTools: (id, credentialId) => query('connectors/tools', { id, credentialId }),
    authorizeConnector: (id, name, credentialId, etag) => query('connectors/authorize', { id, name, credentialId, etag }),
    getConnectorAuthorization: async (id) => {
      const epoch = generation
      const result = await query<ConnectorAuthorizationStatus>('connectors/authorization', { id })
      if (result.status === 'succeeded') {
        try { await get().refreshConnectors() } catch (error) { if (epoch === generation) set({ error: errorMessage(error) }) }
      }
      if (epoch !== generation) throw new Error(STALE)
      return result
    },

    reset: () => {
      generation++
      configTask = null
      configObserved = false
      configWanted = false
      requestedRevision = 0
      configMinimum = undefined
      resourceSave = Promise.resolve()
      sessionSaves.clear()
      set({ config: null, status: null, loading: false, error: null, needsRestart: false, sessionResources: {}, skillPackages: {} })
    },
    load: () => loadConfig(),
    onConfigChanged: () => {
      if (configObserved || get().config) void loadConfig()
    },
    loadStatus: async () => {
      if (windowTarget?.()?.transport === 'relay') return
      const read = ++statusRead
      const previousLogging = get().status?.requestLogging
      const status = await attempt((agent) => agent.request<RuntimeStatus>('_monkeyai/runtime/status', {}), null)
      if (!status || read !== statusRead) return
      // 读取期间已确认的开关优先，其余诊断字段仍取本次快照。
      const currentLogging = get().status?.requestLogging
      set({ status: currentLogging && currentLogging !== previousLogging ? { ...status, requestLogging: currentLogging } : status })
    },
    getModel: (id) => readResource<UserModel>('_monkeyai/config/models/get', { id }),
    // 旧 runtime 会按 ACP 的 limit 截断列表，省略时只给 20 项。新版列举时忽略此参数。
    searchGroups: (q, limit = q.trim() ? 20 : 100) => scopedAccount<GroupSummary[]>('_monkeyai/groups/search', { q, limit }),
    searchUsers: (query) => scopedAccount<UserSummary[]>('_monkeyai/users/search', { q: query, limit: 20 }),
    saveModel: async (input, id, draftApprovalId) => {
      const epoch = generation
      const reply = await scoped(agent => agent.request<(ConfigView | ConfigReadReference) & { modelWrite?: ModelSaveReceipt }>('_monkeyai/config/models/save', { input, id, ...(draftApprovalId && { draftApprovalId }), _meta: { catalogRefresh: 'background' } }))
      await acceptReply(reply, false, epoch, true)
      return reply.modelWrite
    },
    discoverModels: async (input) => (await scoped((agent) => agent.request<DiscoverModelsResult>('_monkeyai/config/models/discover', input))).models,
    testModel: (input) => scoped((agent) => agent.request<ModelTestResult>('_monkeyai/config/models/test', input)),
    createModels: async (inputs) => {
      const epoch = generation
      const response = await scoped((agent) => agent.request<{ results: ModelCreateResult[]; config: ConfigView | ConfigReadReference }>('_monkeyai/config/models/create-many', { inputs, _meta: { catalogRefresh: 'background' } }))
      await acceptReply(response.config, false, epoch, true)
      return response.results
    },
    deleteModel: (id) => apply('_monkeyai/config/models/delete', { id }, false, true),
    rememberThinking: async (model, thinking) => {
      const saved = await attempt((agent) => agent.request<{ model: string; thinking: ModelThinking | null }>('_monkeyai/preferences/model-thinking/set', { model, thinking }), null)
      if (!saved) return
      set(state => {
        if (!state.config) return {}
        const values = { ...state.config.models.thinking }
        if (saved.thinking) values[saved.model] = saved.thinking
        else delete values[saved.model]
        return { config: { ...state.config, models: { ...state.config.models, thinking: values } } }
      })
    },
    saveMcp: (servers) => apply('_monkeyai/config/mcp/set', { servers, _meta: { catalogRefresh: 'background' } }),
    testMcp: (server) => scoped((agent) => agent.request<LocalMcpTestResult>('_monkeyai/config/mcp/test', { server })),
    saveDisplay: (patch) => apply('_monkeyai/config/display/set', patch),
    saveGoals: (preferences) => apply('_monkeyai/config/goals/set', preferences),
    saveExperts: (experts) => apply('_monkeyai/config/experts/set', { experts, _meta: { catalogRefresh: 'background' } }),
    syncNow: async kind => {
      if (kind) return refreshKind(kind)
      await apply('_monkeyai/config/sync', {}, false)
      const error = get().config?.models.status?.error ?? Object.values(get().config?.resourceSyncStatus ?? {}).find(status => status.error)?.error
      if (error) throw new Error(error)
    },
    refreshConnectors: () => refreshKind('connector'),
    getRequestLogging: sessionId => scoped(agent => agent.request<RequestLoggingStatus & { path?: string }>(
      '_monkeyai/runtime/request-logging/get', sessionId === undefined ? {} : { sessionId },
    )),
    setRequestLogging: async enabled => {
      const requestLogging = await scoped(agent => agent.request<RequestLoggingStatus>('_monkeyai/runtime/request-logging/set', { enabled }))
      set(({ status }) => status ? { status: { ...status, requestLogging } } : {})
    },
    restartEngine: async () => {
      await scoped((agent) => agent.request('_monkeyai/runtime/restart', {}))
      set({ needsRestart: false })
      await get().loadStatus()
    },
  }
})
