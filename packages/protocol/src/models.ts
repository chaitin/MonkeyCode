/**
 * [INPUT]: 依赖 resources 的共享对象与归属类型，以及服务端模型接口契约。
 * [OUTPUT]: 提供模型目录、个人模型编辑、档位配置比较、型号发现、试调用与同步状态类型。两个客户端共用接入地址解析以及新建对话模型的容量和思考预设。
 * [POS]: 客户端与运行时共用的模型契约；目录 model 用于调用，编辑 model_id 表示上游型号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// https://github.com/chaitin/MonkeyCode/blob/main/monkeyai/backend/api/agent.yaml
import type { GroupSummary, ResourceOwnership } from './resources'
/** 对话协议：仅这些协议能送进引擎跑一轮对话；媒体模型通过网关调用。 */
export type ModelProtocol = 'openai_chat_completions' | 'openai_responses' | 'anthropic'
export type TextModelProtocol = ModelProtocol
export const CHAT_PROTOCOLS = ['openai_chat_completions', 'openai_responses', 'anthropic'] as const satisfies readonly ModelProtocol[]
/**
 * 目录里还有对话之外的模型（生图、视频……），交给别的模式使用，客户端照常展示但不拿它发消息。
 * 服务端会继续新增类型，所以协议与类型都不穷举：认识的给出字面量便于补全，其余按普通字符串处理，
 * 界面对不认识的值也要能照常展示。
 */
export type CatalogModelProtocol = ModelProtocol | 'image_generation' | 'video_generation' | (string & Record<never, never>)
export type ModelKind = 'text' | 'image' | 'video' | (string & Record<never, never>)

/** 能不能拿它跑对话：只有文本模型（`kind` 缺省按 `text`，老服务端不带这个字段）配对话协议才算。 */
export function isChatModel<T extends { protocol: CatalogModelProtocol; kind?: ModelKind }>(model: T): model is T & { protocol: ModelProtocol } {
  return (!model.kind || model.kind === 'text') && (CHAT_PROTOCOLS as readonly string[]).includes(model.protocol)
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

export type VideoMode = 'text_to_video' | 'image_to_video' | 'last_frame_to_video' | 'first_last_to_video' | 'reference_image_to_video'
export interface VideoModelConfig {
  modes: VideoMode[]
  limits?: Partial<Record<VideoMode, Record<string, { choices?: unknown[]; min?: number; max?: number; step?: number }>>>
  defaults: Partial<Record<VideoMode, Record<string, unknown>>>
  params: Array<{ name: string; type: string; choices?: unknown[]; min?: number; max?: number; step?: number }>
  param_rules?: Array<{ when: { modes?: VideoMode[]; param_equals?: Record<string, unknown> }; name: string; choices?: unknown[]; min?: number; max?: number; step?: number }>
  references: Array<{ role: string; media_type: string; max_count: number; mime: string[]; max_bytes: number; min_width?: number; max_width?: number; min_height?: number; max_height?: number; min_aspect_ratio?: string; max_aspect_ratio?: string }>
  reference_modes: Array<{ mode: VideoMode; required_roles: string[]; optional_roles: string[] }>
  prompt_max_characters: number
  prompt_required_when?: Array<{ modes?: VideoMode[]; param_equals?: Record<string, unknown> }>
}
export interface VideoModelPricing {
  rates: Array<{ resolution: string; credits_per_second: string }>
}

export const THINKING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingEffort = typeof THINKING_EFFORTS[number]
export interface ReasoningConfig {
  supported_efforts: ThinkingEffort[]
  default_effort: ThinkingEffort | 'none'
}

/** 服务端允许重排档位。编辑表单和保存回执按相同的默认值与强度集合比较。 */
export function sameReasoningConfig(a?: ReasoningConfig, b?: ReasoningConfig): boolean {
  return a === b || (!!a && !!b && a.default_effort === b.default_effort
    && a.supported_efforts.length === b.supported_efforts.length
    && a.supported_efforts.every(effort => b.supported_efforts.includes(effort)))
}

export function defaultReasoningConfig(): ReasoningConfig {
  return { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }
}

/** 去掉默认档时回到关闭，始终保持默认值可选。 */
export function toggleReasoningEffort(config: ReasoningConfig, effort: ThinkingEffort, enabled: boolean): ReasoningConfig {
  const efforts = THINKING_EFFORTS.filter(item => item === effort ? enabled : config.supported_efforts.includes(item))
  const selected = config.default_effort
  return { supported_efforts: efforts, default_effort: selected !== 'none' && efforts.includes(selected) ? selected : 'none' }
}

export function isReasoningConfig(value: unknown): value is ReasoningConfig {
  if (typeof value !== 'object' || value === null) return false
  const { supported_efforts: efforts, default_effort: selected } = value as Partial<ReasoningConfig>
  return Array.isArray(efforts) && efforts.every(effort => THINKING_EFFORTS.includes(effort))
    && new Set(efforts).size === efforts.length && (selected === 'none' || (selected !== undefined && efforts.includes(selected)))
}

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
  supports_reasoning?: boolean
  reasoning?: ReasoningConfig
  context_window_tokens: number
  max_output_tokens: number
  supports_vision: boolean
}

/** 新建对话模型没有容量信息时使用；用户可在保存前调整。 */
export const DEFAULT_CHAT_TOKEN_LIMITS = {
  context_window_tokens: 200_000,
  max_output_tokens: 32_000,
} as const

type ModelUrlIssue = 'urlRequired' | 'invalidUrl' | 'invalidScheme' | 'urlCredentials' | 'videoUrlParameters'

/** 先检查原文是否有主机，避免 URL 自动把路径或反斜杠修复成另一台主机。 */
export function parseModelBaseUrl(value: string, video = false): { url: string; issue?: never } | { issue: ModelUrlIssue; url?: never } {
  const input = value.trim()
  if (!input) return { issue: 'urlRequired' }
  const parts = /^([a-z][a-z\d+.-]*):\/\/([^/?#]*)/i.exec(input)
  if (!parts) return { issue: 'invalidUrl' }
  const scheme = parts[1].toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') return { issue: 'invalidScheme' }
  const authority = parts[2]
  if (authority.includes('@')) return { issue: 'urlCredentials' }
  // 手机端 URL 实现对端口较宽松，两端都先检查主机和端口。
  const hostPort = /^(?:\[[\da-f:.]+\]|[^:[\]\s<>^|]+)(?::(\d*))?$/i.exec(authority)
  if (!hostPort || Number(hostPort[1]) > 65535 || input.includes('\\') || /[\r\n\t]|%(?![\da-f]{2})/i.test(input)) return { issue: 'invalidUrl' }
  try {
    const url = new URL(scheme + input.slice(parts[1].length))
    if (!url.hostname) return { issue: 'invalidUrl' }
    if (video && /[?#]/.test(input)) return { issue: 'videoUrlParameters' }
    return { url: url.href.replace(/^(https?:\/\/[^/?#]+)\/$/, '$1') }
  } catch {
    return { issue: 'invalidUrl' }
  }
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
  video_config?: VideoModelConfig
  video_pricing?: VideoModelPricing
  ownership_type: 'system' | 'user'
  user: UserSummary
  shared_users?: UserSummary[]
  shared_groups?: GroupSummary[]
  credit_multiplier: number
}

export interface ModelDirectory {
  version: string
  model_gateway: { base_url: string; authentication: 'api_key' }
  models: AgentModel[]
}

export type MediaModelProvider = 'openai_images' | 'openai_responses_image' | 'xai' | 'minimax' | 'agnes' | 'volcengine'
export type UserModelProtocol = TextModelProtocol | 'image_generation' | 'video_generation'
export type UserVideoModelConfig = Pick<VideoModelConfig, 'modes' | 'defaults' | 'limits'>

export interface UserModelInput {
  /** 上游型号，仅在创建和编辑时提交给服务端 */
  model_id: string
  display_name: string
  protocol: UserModelProtocol
  kind?: 'text' | 'image' | 'video'
  provider?: MediaModelProvider | 'passthrough'
  base_url?: string
  /** 更新时省略或为空都保留原密钥 */
  api_key?: string
  /** 仅对话模型使用，媒体模型不提交 Token 能力。 */
  advanced_config?: ModelCapabilities
  image_config?: ImageModelConfig
  video_config?: UserVideoModelConfig
}

export interface CreateUserModelInput extends UserModelInput {
  base_url: string
  api_key: string
}

/** 新增模型前向服务商拉取型号列表的接入信息；密钥只用于这一次请求，运行时不保存也不记日志。 */
export interface DiscoverModelsInput {
  protocol: TextModelProtocol
  base_url: string
  api_key: string
}

/**
 * 服务商列出的一个型号。能力字段只在服务商响应自带、或引擎能力表能查到时给出；
 * 缺的由界面按常见值预填并提示核对，这里不猜。
 */
export interface DiscoveredModel {
  /** 上游型号，创建时作为 model_id 提交 */
  id: string
  display_name?: string
  context_window_tokens?: number
  max_output_tokens?: number
  supports_vision?: boolean
}

export interface DiscoverModelsResult {
  models: DiscoveredModel[]
}

/** 运行时直连服务商时的失败分类；列型号和试调用共用一份，界面按它取文案。 */
export const UPSTREAM_REASONS = [
  'upstream_unauthorized',
  'upstream_models_unsupported',
  'upstream_model_not_found',
  'upstream_request_rejected',
  'upstream_rate_limited',
  'upstream_unavailable',
  'upstream_unreachable',
  'upstream_invalid_response',
  'upstream_error',
] as const
export type UpstreamReason = (typeof UPSTREAM_REASONS)[number]

/** 试调用草稿配置：用刚填的接入信息直接请求服务商，确认这个型号真的能调通 */
export interface TestModelInput extends DiscoverModelsInput {
  model_id: string
}

/** 试调用已保存的模型：服务端不回传密钥，按真实调用路径经网关发请求 */
export interface TestSavedModelInput {
  id: string
}

export type ModelTestRequest = TestModelInput | TestSavedModelInput

/** 调不通是正常的测试结果，不是请求错误；只有输入本身不合法才报参数错误。 */
export interface ModelTestResult {
  ok: boolean
  reason?: UpstreamReason
  /** 服务商的错误说明，已抹掉密钥并截断 */
  message?: string
  /** 服务商回显的型号，用来确认打到的是同一个模型 */
  model?: string
}

/** 批量新建里一条的结果：index 对应提交数组的下标，成功带服务端分配的 id，失败带原因 */
export interface ModelSaveReceipt {
  id?: string
  approval_id?: string
  reasoning_saved?: boolean
}

export interface ModelCreateResult extends ModelSaveReceipt {
  index: number
  error?: string
}

export interface UserModel extends Omit<UserModelInput, 'api_key'> {
  base_url: string
  approval_id?: string
  base_url_redacted?: boolean
  id: string
  ownership_type: 'user'
  user: UserSummary
  api_key_configured: boolean
  credit_multiplier: number
  shared_groups?: GroupSummary[]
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
  connectionError?: boolean
  state: 'disabled' | 'idle' | 'syncing' | 'ok' | 'error'
  version: string | null
  fetchedAt: string | null
  gatewayBaseUrl: string | null
  keyPrefix: string | null
  keyExpiresAt: string | null
  error: string | null
}
