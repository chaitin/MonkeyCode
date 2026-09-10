import type { UserSummary } from './models'

/** 设置中的资源归属；共享给别人不会改变资源本身的归属。 */
export type ResourceCategory = 'team' | 'mine' | 'shared'

export type ShareableResourceType = 'model' | 'skill' | 'connector' | 'expert'

/** POST / DELETE /api/v1/resources/shares；只读使用授权。 */
export interface ShareResourcesInput {
  resources: { type: ShareableResourceType; id: string }[]
  user_ids: string[]
}

/** 老版本资源目录不包含归属信息，按团队提供的资源兼容。 */
export interface ResourceOwnership {
  ownership_type?: 'system' | 'user'
  owner_user_id?: string
  owner_name?: string
  creator?: UserSummary
  /** 所有者可见的共享用户摘要；旧服务端可能省略。 */
  shared_users?: UserSummary[]
  revision?: number
}

export interface ResourceGrant {
  user_id?: string | null
  group_id?: string | null
  usage_requirement: 'optional' | 'required'
}
export interface UserResource extends ResourceOwnership {
  id: string
  name: string
  revision: number
  ownership_type: 'system' | 'user'
  owner_user_id: string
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
export interface UserSkill extends UserResource {
  description: string
  package_file_name?: string
  package_sha256: string
  package_size_bytes: number
  file_count: number
  tags: { id: string; name: string }[]
}
export interface ExpertProviderBinding {
  provider_id: string
  required?: boolean
  tool_allowlist?: string[]
  tool_denylist?: string[]
}
export interface UserExpertInput {
  name: string
  description?: string
  prompt?: string
  default_model_id?: string | null
  rule_ids?: string[]
  skill_ids?: string[]
  providers?: ExpertProviderBinding[]
}
export interface UserExpert extends UserResource {
  description: string
  prompt: string
  default_model_id: string | null
  rule_ids: string[]
  skill_ids: string[]
  providers: ExpertProviderBinding[]
}
export interface UserConnectorInput {
  name: string
  description?: string
  provider_id?: string
}
export interface OAuthConnectionConfig {
  authorization_url?: string
  token_url?: string
  client_id?: string
  scopes?: string
}
export interface UserConnectorProviderInput {
  name: string
  description?: string
  url?: string
  authorization_mode?: 'none' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  oauth_config?: OAuthConnectionConfig
  header_schema?: Record<string, unknown>
  oauth_client_secret?: string
}
export interface UserConnectorProvider extends UserResource {
  description: string
  url: string
  authorization_mode: 'none' | 'centralized' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  oauth_config?: OAuthConnectionConfig
  header_schema?: Record<string, unknown>
  icon_path?: string
}
export interface UserConnector extends UserResource {
  description: string
  provider_id: string
  url: string
  authorization_mode: 'none' | 'centralized' | 'independent'
  authorization_method?: 'http_header' | 'oauth' | null
  oauth_config?: OAuthConnectionConfig
  callback_url: string
  config_revision: number
  credential_configured: boolean
  connection_status: string
  tool_count: number
}
export interface ManagedResources {
  rule: UserRule
  skill: UserSkill
  connector: UserConnector
  provider: UserConnectorProvider
  expert: UserExpert
}
export interface ResourceInputs {
  rule: UserRuleInput
  skill: UserSkillInput
  connector: UserConnectorInput
  provider: UserConnectorProviderInput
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
}
export interface ConnectorAuthorizationStatus {
  id: string
  status: 'pending' | 'processing' | 'authorized' | 'error' | 'expired'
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
}
export interface MCPGateway {
  url: string
  transport: 'streamable_http'
  authentication: 'api_key'
  required_scope: 'mcp:invoke'
}
