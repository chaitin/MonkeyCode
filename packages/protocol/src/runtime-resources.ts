/**
 * [INPUT]: 依赖资源目录、连接器和技能准备类型。
 * [OUTPUT]: 定义可原子写入的单项设备默认值。定义资源默认选择、会话知识库范围、引擎展示快照与带配置版本的会话资源状态。
 * [POS]: 客户端与 runtime 共用的资源契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { AgentConnector, ConnectorDependency, LocalizedText, ResourceIssue, ResourceOwnership, ResourceTag, SkillPackageState } from './resources'
/** Client resource choices and presentation-safe engine snapshots. */
export interface ToolFilter {
  whitelist?: string[]
  blacklist?: string[]
}

const infrastructureTools = new Set(['CapabilitySearch', 'ToolSearch', 'ToolLoad', 'SkillSearch', 'SkillLoad', 'Skill', 'Workflow', 'StructuredOutput'])

/** Discovery, loading and protocol tools are controlled by the engine. */
export function isInfrastructureTool(name: string): boolean {
  return infrastructureTools.has(name)
}

/** Legacy persisted filters may contain tools that became infrastructure. */
export function migrateToolFilter(filter: ToolFilter): ToolFilter {
  if (![...(filter.whitelist ?? []), ...(filter.blacklist ?? [])].some(isInfrastructureTool)) return filter
  const whitelist = filter.whitelist?.filter(name => !isInfrastructureTool(name))
  // An empty whitelist means unrestricted. Keep a legacy discovery-only
  // whitelist restrictive until the user selects an executable tool.
  return { ...filter,
    ...(filter.whitelist ? { whitelist: whitelist!.length ? whitelist : filter.whitelist } : {}),
    ...(filter.blacklist ? { blacklist: filter.blacklist.filter(name => !isInfrastructureTool(name)) } : {}),
  }
}

export interface ConnectorProviderRef {
  identifier: string
  required: boolean
  tool_filter: ToolFilter
}

/** Authoring data owned by the client; the runtime compiles expert.json and its files. */
export interface LocalExpertDefinition {
  id: string
  name: string
  description: string
  category?: string
  tags?: string[]
  prompt: string
  default_model: string
  builtin_tools: ToolFilter
  skill_ids: string[]
  rule_ids: string[]
  connectors: ConnectorDependency[]
}

/**
 * 服务端连接器在资源选择里的服务键：tool_states 的键与 mcp_tool 变化的 server，enabled 的键是 'mcp/' + 服务键。
 * 本机 MCP 与宿主能力的服务键就是名字；引擎里的服务名（配置视图的 runtimeName）另行派生，不用来记选择。
 */
export function connectorServerKey(id: string): string {
  return 'server/' + id
}

export interface ResourcePreferences {
  missing_expert_knowledge?: boolean
  required_knowledge_base_ids?: string[]
  /** 默认启用或本会话选定的知识库；新会话继承默认值，显式空数组清空选择。 */
  knowledge_base_ids?: string[]
  enabled: Record<string, boolean>
  /** 第一层键是服务键，见 connectorServerKey */
  tool_states: Record<string, Record<string, boolean>>
  builtin_tools: ToolFilter
  connector_bindings: Record<string, string>
}

export type ResourcePreferenceChange =
  | { kind: 'knowledge_selection'; ids: string[] }
  | { kind: 'skill_selection'; ids: string[] }
  | { kind: 'resource'; id: string; enabled: boolean }
  /** server 是服务键，见 connectorServerKey */
  | { kind: 'mcp_tool'; server: string; name: string; enabled: boolean }
  | { kind: 'builtin_tool'; name: string; enabled: boolean }
  | { kind: 'connector_credential'; connectorId: string; credentialId: string }

export type DefaultResourceChange =
  | Extract<ResourcePreferenceChange, { kind: 'resource' | 'mcp_tool' | 'builtin_tool' }>
  | { kind: 'knowledge_base'; id: string; enabled: boolean }

export interface RuntimeResourceItem {
  id: string
  kind: 'rule' | 'skill' | 'expert' | 'tool' | 'mcp_server'
  name: string
  source?: string
  parent_id?: string
  version?: string
  digest?: string
  enabled: boolean
  available: boolean
  status: string
  reason?: string
}

export interface ResourceSnapshot {
  revision: number
  state_version: number
  items: RuntimeResourceItem[]
  capability_index?: CapabilityIndexStatus
}

export interface CapabilityIndexStatus {
  catalog_id: string
  view_id?: string
  resource_revision: number
  generation: string
  status: string
  document_count: number
}

export interface ExpertSummary extends ResourceOwnership, LocalizedText {
  id: string
  name: string
  description: string
  /** skills[].name 是命令名，不翻译；title 是显示名（与命令名不同时才有），name_i18n 翻译显示名 */
  skills: ({ id: string; name: string; description: string; invokable?: boolean; title?: string } & LocalizedText)[]
  ruleIds?: string[]
  missingKnowledgeAccess?: boolean
  knowledgeBaseIds?: string[]
  connectors?: ConnectorDependency[]
  /** 服务端专家有头像时为读取路径（带 ?v= 摘要）；经 resources/image 取图，本机专家没有 */
  avatar_path?: string
  tags?: ResourceTag[]
}

/** Public, currently callable skill name; no prompt bodies or package paths. */
export interface SkillCommand {
  name: string
  description: string
  /** 客户端内置命令（如 /compact），不对应技能包，也不发给引擎 */
  builtin?: true
  /** 技能的显示名（已按界面语言挑好），与命令名不同时才有；菜单显示成「/命令名 显示名」 */
  title?: string
  /** 当前对话还没启用的技能的资源 id：选中时先为本次对话启用，runtime 只认已启用的 /命令 */
  enableId?: string
  /** 还没下载、命令名未知的技能的资源 id：name 只是目录里的显示名，选中时先下载，再用包里的命令名补全 */
  resolveId?: string
}

export interface ConversationRule extends ResourceOwnership, LocalizedText {
  id: string
  referenceId: string
  name: string
  content: string
  source: 'team' | 'personal'
  /** 后台把这条规则标为必选：默认开关与会话开关都不能关掉它。缺省即不强制。 */
  required?: boolean
}

/** 服务端已确认删除或不再可见、被自动移出会话选择的技能；name 取不到时为 null */
export interface RemovedSkill { id: string; name: string | null }

export interface SessionResourceState {
  /** 与会话状态同时读取，用于提交资源选择时拒绝过期窗口。 */
  configurationRevision?: number
  /** 最近一次自动移除的通知；notice 唯一标识一次移除，at 为移除时间（毫秒） */
  removedSkills?: { notice: string; at: number; skills: RemovedSkill[] }
  skillSelectionNeedsReview?: boolean
  skillPreparations?: SkillPackageState[]
  sessionId: string
  instance: number
  snapshot: ResourceSnapshot | null
  updating: boolean
  error: string | null
  preferences: ResourcePreferences
  preferencesRevision: number
  expert?: ExpertSummary
  /** 解析后的连接器；runtimeName 是它在引擎里的服务名，连接器目录还没同步下来时客户端靠它对回快照 */
  connectors?: (AgentConnector & { runtimeName?: string })[]
  connectorIssues?: ResourceIssue[]
}
