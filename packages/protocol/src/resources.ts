/**
 * [INPUT]: 依赖模型协议中的用户摘要。
 * [OUTPUT]: 导出资源定义、授权、凭证、工具、含知识库的共享与专家 ZIP 导入协议类型，以及头像保存、ZIP 导入能力和图片响应版本。 专家预检报告首个受限依赖，导入结果区分复用和新建，声明可继续状态。区分正式资源、审核单及逐项分享状态。
 * [POS]: 客户端与运行时的资源契约；凭证详情与含网关的目录视图分开定义。个人连接器详情与写入共用服务端的 skip_tls_verify 字段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { UserSummary } from './models'

/** 设置中的资源归属；共享给别人不会改变资源本身的归属。 */
export type ResourceCategory = 'team' | 'mine' | 'shared'
export type ResourceOrigin = 'server' | 'local' | 'builtin'

export type ShareableResourceType = 'model' | 'rule' | 'skill' | 'connector' | 'expert' | 'kb'

/** 虚拟根组：列出分组时作为树根返回，共享给根组表示授权全部成员。 */
export const ROOT_GROUP_ID = '00000000-0000-0000-0000-000000000000'

export interface GroupSummary {
  id: string
  name: string
  /** 缺少分组摘要时保留 ID，仍可撤销授权；根组没有父组。 */
  parent_id?: string
}

export interface ShareTargets {
  user_ids?: string[]
  group_ids?: string[]
}

export interface ResourceRecipients {
  users: UserSummary[]
  groups: GroupSummary[]
}

/** POST / DELETE /api/v1/resources/shares；只读使用授权。 */
export interface ShareResourcesInput extends ShareTargets {
  resources: { type: ShareableResourceType; id: string }[]
}

/** 资源归属与来源；服务端保留原始所有者字段，本机资源标记为 local。 */
export interface ResourceOwnership {
  /** Client presentation metadata; independent of the engine's resource source field. */
  scope?: ResourceCategory
  origin?: ResourceOrigin
  ownership_type?: 'system' | 'user'
  user?: UserSummary | null
  /** 仅所有者可见的共享用户摘要。 */
  shared_users?: UserSummary[]
  /** 仅所有者可见的直接共享分组，不展开成员。 */
  shared_groups?: GroupSummary[]
  revision?: number
}

export interface ResourceGrant {
  user_id?: string | null
  group_id?: string | null
  usage_requirement: 'optional' | 'required'
}
export interface UserResource extends ResourceOwnership {
  approval_id?: string
  id: string
  name: string
  revision: number
  ownership_type: 'system' | 'user'
  user: UserSummary
  enabled?: boolean
  grants: ResourceGrant[]
  created_at?: string
  updated_at?: string
}
export interface UserRuleInput {
  name: string
  content: string
}
export interface UserRule extends UserResource {
  content: string
}
export interface UserSkillInput {
  name: string
  description?: string
  content?: string
  tag_ids?: string[]
}
export interface SkillManifest {
  name: string
  description: string
  content: string
  revision: number
}
/** 当前可见技能包中的只读指令，不包含编辑授权与凭证。 */
export interface SkillContent {
  content: string
  package_sha256?: string
}
/**
 * 服务端资源的多语言文本：语言标签（BCP 47，如 zh-CN、en-US、en）→ 文本，原样透传服务端映射。
 * 不保证每种语言都有，界面按当前语言挑选，缺失时用基础 name / description；规则没有基础描述。
 */
export interface LocalizedText {
  name_i18n?: Record<string, string>
  description_i18n?: Record<string, string>
}
export interface ResourceTag { id: string; name: string }
/** 技能、专家、连接器的标签目录（各自的 /tags 接口） */
export interface ResourceTags {
  version: string
  tags: ResourceTag[]
}
export type SkillTags = ResourceTags
/** 专家头像、连接器或知识库图标的共用回执；runtime 带账号凭证读取，界面使用 data URL。 */
export interface ResourceImage {
  dataUrl: string
  /** runtime 实际使用的目录路径；旧 runtime 不返回，客户端不得按预期路径缓存。 */
  path?: string
}
/** initialize.agentCapabilities._meta.resourceSupport；保存仍需检查服务端。 */
export interface ResourceSupport { expertAvatar: 1; expertImportAvatar?: 1 }
export type ResourceImageKind = 'expert' | 'connector'
export type SkillPackageStatus = 'absent' | 'queued' | 'downloading' | 'verifying' | 'ready' | 'failed'
/** Download state is account scoped and independent of a session's accepted resource configuration. */
export interface SkillPackageState {
  resourceId: string
  packageVersion: string
  stateVersion: number
  status: SkillPackageStatus
  downloadedBytes?: number
  totalBytes?: number
  errorCode?: string
}
export interface SkillPackagesChanged { stateVersion: number; items: SkillPackageState[] }
/** Public catalog view. A downloadable entry does not imply a selected session resource. */
export interface SkillCatalogItem extends ResourceOwnership, LocalizedText {
  id: string
  resourceId: string
  name: string
  description: string
  required: boolean
  version: string | null
  updated_at: string
  ready: boolean
  tags: ResourceTag[]
  command_name?: string | null
  invokable?: boolean | null
}
/** 本地导入源；父目录会展开为直接包含 SKILL.md 的子目录。 */
export interface SkillImportSource {
  path: string
  name: string
  skillName?: string
  description?: string
  fileCount?: number
  error?: string
}
export type ExpertDependencyKind = 'skill' | 'rule'

/** 专家发布包的只读预检；摘要用于确认时核对同一份 ZIP。 */
export interface ExpertImportPreview {
  /** 请求核对受限依赖时返回。空对象表示全部可复用。 */
  dependencyCheck?: { failedResource?: string; error?: string }
  sha256: string
  name: string
  description: string
  /** 角色设定正文，只用于导入前预览；超过约 100 KiB 时截断 */
  prompt?: string
  /** 角色设定被截断时为 true */
  promptTruncated?: boolean
  /** 已校验的包内头像 data URL；确认导入后随专家正文保存。 */
  avatar?: string
  skills: { name: string; description: string; fileCount: number }[]
  rules: { slug: string; name: string }[]
  connectors: string[]
  knowledge_bases?: string[]
  /** 导入不保存的发布元数据，例如 slug 和 tags。 */
  ignoredFields: string[]
}
export interface ExpertImportProgress {
  completed: number
  total: number
  stage: 'checking' | 'skill' | 'rule' | 'expert'
  name: string
}

/** 跨资源创建不是事务；失败时保留已确认创建的个人资源，不自动重放。 */
export interface ExpertImportResult extends Partial<ResourceApprovalReceipt> {
  expert?: ResourceDetail<UserExpert>
  skills: { name: string; id: string; reused?: boolean }[]
  rules: { name: string; id: string; reused?: boolean }[]
  canResume?: boolean
  cause?: 'timeout' | 'connection' | 'conflict'
  error?: string
  pendingResource?: string
  failedResource?: string
  outcomeUnknown?: boolean
}
export interface UserSkill extends UserResource {
  draft?: { content: string }
  description: string
  package_file_name?: string
  package_sha256: string
  package_size_bytes: number
  file_count: number
  tags: { id: string; name: string }[]
}
export interface ConnectorDependency {
  connector_id: string
  required?: boolean
  tool_allowlist?: string[]
  tool_denylist?: string[]
}
export interface UserExpertInput {
  name: string
  /** PNG/JPEG/WebP data URL，最多 256 KiB、512×512；省略保留，null 删除。 */
  avatar?: string | null
  description?: string
  prompt?: string
  default_model_id?: string | null
  rule_ids?: string[]
  skill_ids?: string[]
  knowledge_base_ids?: string[]
  connectors?: ConnectorDependency[]
}
export interface UserExpert extends UserResource {
  avatar_path?: string
  description: string
  prompt: string
  default_model_id: string | null
  rule_ids: string[]
  skill_ids: string[]
  knowledge_base_ids?: string[]
  connectors: ConnectorDependency[]
}
/** 只读专家预览；由公开清单投影，不包含包下载路径或连接凭据。 */
export interface ExpertDetailsView extends LocalizedText {
  expert_id: string
  name?: string
  prompt: string
  version: string
  available: boolean
  default_model_id?: string | null
  rules: ({ id: string; name: string; content: string; required: boolean } & LocalizedText)[]
  skills: ({ id: string; name: string; description: string; command_name?: string; invokable?: boolean } & LocalizedText)[]
  knowledge_base_ids?: string[]
  connectors: ({ id: string; name: string; required: boolean; tool_allowlist: string[]; tool_denylist: string[] } & LocalizedText)[]
  issues: ResourceIssue[]
}
export interface OAuthConnectionConfig {
  authorization_url?: string
  token_url?: string
  client_id?: string
  scopes?: string
}
export interface UserConnectorInput {
  name: string
  description?: string
  url?: string
  skip_tls_verify?: boolean
  authorization_mode?: 'none' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  oauth_config?: OAuthConnectionConfig
  oauth_client_secret?: string
}
export interface UserConnector extends UserResource {
  url_redacted?: boolean
  oauth_config_redacted?: boolean
  description: string
  url: string
  skip_tls_verify?: boolean
  authorization_mode: 'none' | 'centralized' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  oauth_config?: OAuthConnectionConfig
  callback_url: string
  config_revision: number
  credential_configured: boolean
  connection_status: string
  tool_count: number
  credentials?: ConnectorCredential[]
  icon_path?: string
}
export interface ManagedResources {
  rule: UserRule
  skill: UserSkill
  connector: UserConnector
  expert: UserExpert
}
export interface ResourceInputs {
  rule: UserRuleInput
  skill: UserSkillInput
  connector: UserConnectorInput
  expert: UserExpertInput
}
export type ManagedResourceType = keyof ManagedResources
export interface ResourceDetail<T extends UserResource = UserResource> {
  resource: T
  etag: string
}
export interface ConnectorAuthorization {
  id: string
  authorization_url: string
  expires_at: string | null
}
export interface ConnectorAuthorizationStatus {
  id: string
  /** 服务端以后可能新增状态，界面只对认识的终态收尾 */
  status: 'pending' | 'processing' | 'succeeded' | 'failed' | 'expired' | (string & {})
  credential_id?: string | null
  expires_at?: string | null
}
export interface ConnectorTestResult {
  connection_status: string
  tool_count: number
}
export interface MCPTool {
  id?: string
  name: string
  description?: string
  input_schema?: Record<string, unknown>
  enabled?: boolean
  credits_per_call?: number
}
export interface CredentialInput { name: string; http_headers: Record<string, string> }
export interface CredentialPatch { name?: string; http_headers?: Record<string, string> }
export interface ConnectorCredential {
  id: string
  connector_id: string
  user: UserSummary | null
  name: string
  revision: number
  config_revision?: number
  authorization_status: 'authorized' | 'authorization_required' | 'revoked'
  connection_status: 'unknown' | 'connected' | 'error'
  header_names?: string[]
  last_checked_at?: string | null
  last_error?: string | null
  oauth_expires_at?: string | null
  created_at?: string | null
  updated_at?: string | null
  revoked_at?: string | null
}
export interface CredentialDetail { credential: ConnectorCredential; etag: string }
export interface AgentCredential extends ConnectorCredential {
  tools: MCPTool[]
  tools_version?: string
  mcp_gateway?: MCPGateway
}
export interface AgentConnector extends ResourceOwnership, LocalizedText {
  id: string
  name: string
  description?: string
  /** 服务端返回的连接器 slug；只用于展示名被翻译时补出原始标识，缺失就只显示名称 */
  slug?: string
  /** 有图标时为服务端读取路径（带 ?v= 摘要），内容变化路径就变；经 resources/image 取图 */
  icon_path?: string
  tags?: ResourceTag[]
  authorization_mode: 'none' | 'centralized' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  authorization_status?: 'authorized' | 'not_required' | 'authorization_required'
  connection_status?: string
  capabilities: ('catalog' | 'invoke')[]
  mcp_gateway?: MCPGateway
  tools?: MCPTool[]
  tools_version?: string
  credentials?: AgentCredential[]
  credential_id?: string
  required?: boolean
  tool_allowlist?: string[]
  tool_denylist?: string[]
}
/** tools：tool_name_unsupported 列出名字超出当前模型上限、没有下发的工具 */
export interface ResourceIssue { code: string; blocking: boolean; connector_id?: string; tools?: string[] }
export interface ResolveResourcesInput {
  expert_id?: string
  rule_ids?: string[]
  skill_ids?: string[]
  connector_ids?: string[]
  connector_bindings?: Record<string, string>
}
export interface MCPGateway {
  url: string
  transport: 'streamable_http'
  authentication: 'api_key'
  required_scope: 'mcp:invoke'
}
export interface ResourceApprovalReceipt {
  resource_id: string
  approval_id: string
}
export interface ResourceShareOutcome {
  resource_type: ShareableResourceType
  resource_id: string
  subject_type: 'user' | 'group'
  subject_id: string
  access_level?: 'read_only' | 'read_write'
  /** 旧 runtime 丢弃回执且回读未能确认该授权时，控制端标记 unconfirmed。 */
  status: 'effective' | 'pending' | 'denied' | 'waiting_for_content' | 'revoked' | 'unconfirmed'
  approval_id?: string
}
export interface ResourceShareResult {
  results?: ResourceShareOutcome[]
  unshared_knowledge_bases?: { id: string; name: string; reason: string }[]
}
