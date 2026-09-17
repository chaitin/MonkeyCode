// https://github.com/chaitin/MonkeyCode/blob/main/monkeyai/backend/api/agent.yaml
// 模型目录用于调用，UserModel 用于编辑；model 和 model_id 的语义不同。
import type { ResourceOwnership } from './resources'
export type ModelProtocol = 'openai_chat_completions' | 'openai_responses' | 'anthropic'

export type ThinkingEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface ModelThinking {
  enabled: boolean
  effort?: ThinkingEffort
}

export interface UserSummary {
  id: string
  name: string
  email?: string
}

export interface SearchUsersResponse {
  users: UserSummary[]
}

export interface ModelCapabilities {
  context_window_tokens: number
  max_output_tokens: number
  supports_vision: boolean
}

export interface AgentModel extends ModelCapabilities {
  id: string
  /** 服务端下发的网关调用标识，新版为 model_id@id；送入引擎前经 model-gateway 统一成 上游型号@资源id */
  model: string
  display_name: string
  protocol: ModelProtocol
  ownership_type: 'system' | 'user'
  user: UserSummary
  shared_users?: UserSummary[]
  credit_multiplier: number
}

export interface ModelDirectory {
  version: string
  model_gateway: { base_url: string; authentication: 'api_key' }
  models: AgentModel[]
}

export interface UserModelInput {
  /** 上游型号，仅在创建和编辑时提交给服务端 */
  model_id: string
  display_name: string
  protocol: ModelProtocol
  base_url: string
  /** 更新时省略或为空都保留原密钥 */
  api_key?: string
  advanced_config: ModelCapabilities
}

export interface CreateUserModelInput extends UserModelInput {
  api_key: string
}

export interface UserModel extends Omit<UserModelInput, 'api_key'> {
  id: string
  ownership_type: 'user'
  user: UserSummary
  api_key_configured: boolean
  credit_multiplier: number
  authorization: { user_ids: string[]; group_ids: string[] }
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface ModelListing extends AgentModel, Pick<ResourceOwnership, 'scope' | 'origin'> {
  source: 'system' | 'mine' | 'shared'
  ready: boolean
}

/** 只在 main ↔ runtime 传递；不能出现在 renderer 的配置视图中。 */
export interface GatewayKey {
  id: string
  api_key: string
  key_prefix: string
  scopes: string[]
  expires_at: string | null
}

export interface ConfigStatus {
  state: 'disabled' | 'idle' | 'syncing' | 'ok' | 'error'
  version: string | null
  fetchedAt: string | null
  gatewayBaseUrl: string | null
  keyPrefix: string | null
  keyExpiresAt: string | null
  error: string | null
}
