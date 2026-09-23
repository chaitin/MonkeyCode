// https://github.com/chaitin/MonkeyCode/blob/main/monkeyai/backend/api/agent.yaml
// 模型目录用于调用，UserModel 用于编辑；model 和 model_id 的语义不同。
import type { ResourceOwnership } from './resources'
/** 对话协议：能送进引擎跑一轮对话的那几种。个人模型的创建与编辑也只认这些。 */
export type ModelProtocol = 'openai_chat_completions' | 'openai_responses' | 'anthropic'
export type TextModelProtocol = ModelProtocol
export const CHAT_PROTOCOLS = ['openai_chat_completions', 'openai_responses', 'anthropic'] as const satisfies readonly ModelProtocol[]
/** 目录里还有对话之外的模型，交给别的模式使用（如生图 agent），客户端照常展示但不拿它发消息。 */
export type CatalogModelProtocol = ModelProtocol | 'image_generation'
export type ModelKind = 'text' | 'image'

/** 能不能拿它跑对话。`kind` 缺省按 `text`，老服务端不带这个字段时靠协议判断。 */
export function isChatModel<T extends { protocol: CatalogModelProtocol; kind?: ModelKind }>(model: T): model is T & { protocol: ModelProtocol } {
  return model.kind !== 'image' && (CHAT_PROTOCOLS as readonly string[]).includes(model.protocol)
}

export interface ImageModelConfig {
  qualities?: string[]
  aspect_ratios?: string[]
  default_quality?: string
  default_aspect_ratio?: string
  operations?: Array<'generate' | 'edit'>
  max_images?: number
  max_reference_images?: number
  supports_reference_image?: boolean
  supports_mask?: boolean
  allowed_aspect_ratios?: Record<string, string[]>
}

export interface ImageModelPricing {
  base_credits_per_image: string
  quality_multipliers?: Array<{ name: string; multiplier: string }>
  aspect_ratio_multipliers?: Array<{ name: string; multiplier: string }>
  operation_multipliers?: Array<{ name: string; multiplier: string }>
}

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
  protocol: CatalogModelProtocol
  /** 服务端的模型类型；缺省按 `text` 处理。生图模型的上下文与最大输出都是 0。 */
  kind?: ModelKind
  image_config?: ImageModelConfig
  image_pricing?: ImageModelPricing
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
  protocol: TextModelProtocol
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
/** 经 `isChatModel` 筛过的目录项：能选来发消息，协议一定在引擎支持的范围内。 */
export type ChatModelListing = ModelListing & { protocol: ModelProtocol }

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
