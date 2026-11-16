/**
 * [INPUT]: 接收设计资源来源、目录、快照和任务数据，不依赖宿主实现。
 * [OUTPUT]: 导出设计资源与任务契约、内置来源地址和 Agent 工具白名单。
 * [POS]: 设计客户端与宿主共用的协议；内置来源地址同时供 CSP 组装使用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const DESIGN_TYPES = [
  'prototype',
  'web_clone',
  'wireframe',
  'mobile',
  'live_artifact',
  'slide_deck',
  'document',
  'image',
  'video',
  'hyperframes',
  'audio',
  'brand',
  'design_system',
] as const

export type DesignType = (typeof DESIGN_TYPES)[number]
export type DesignTaskPhase = 'BRIEFING' | 'DESIGNING' | 'DESIGN_REVIEW' | 'READY_TO_GENERATE' | 'GENERATING_APPLICATION' | 'APPLICATION'

/**
 * 设计资源来源。`respub` 是带 token 的云端 hub；`monkeyai` 是服务端自己的快照；
 * `ohmyinspire` 是拿不到 hub 凭据时改走的匿名公开目录（design-prompt），没有快照与 publisher。
 */
export type DesignSourceKind = 'respub' | 'monkeyai' | 'ohmyinspire'
export type DesignResourceKind = 'template' | 'design-system' | 'style' | 'direction'

export interface DesignResourceSource {
  kind: DesignSourceKind
  /** 完整 base，含路径前缀，不含尾斜杠 */
  baseUrl: string
  publisherId: string
}

export interface DesignResourceSnapshot {
  source: DesignResourceSource
  /** hub 使用 revision；本地使用 releaseId */
  revision?: string
  releaseId?: string
  /** 匿名公开目录没有快照端点，身份直接取上游列表返回的 asset_snapshot_id */
  assetSnapshotId?: string
  schemaVersion: 1
  digestSchema: 'design-content-v1'
}

/**
 * 固定快照参数：hub 为 `current:<revision>`，本地为 `release:<releaseId>`。
 * 历史 hub 发布允许 `release:<UUID>`，但 Desktop 不作为新选择的来源。
 */
export type DesignSnapshotParameter = string

export interface DesignResourceRef {
  kind: DesignResourceKind
  /** catalog_id */
  id: string
  version: DesignSnapshotParameter
  /** sha256:<64 位小写 hex> */
  digest: string
  /** 旧 ref 可能缺失；读取时按当前 source 补，不改写旧数据 */
  publisherId?: string
}

export interface DesignFileRef {
  path: string
  sha256: string
  size: number
  mime: string
  role?: string
}

export interface DesignCatalogItem {
  ref: DesignResourceRef
  name: string
  description: string
  /** 仅内存展示，禁止序列化进 ref / 任务文件 / 会话存储 */
  previewUrl?: string
  previewVideoUrl?: string
  previewWidth?: number
  previewHeight?: number
  examplePrompt?: string
  category?: string
  context?: string
  colors?: string[]
  capabilities?: string[]
  recommended?: boolean
  localizedTitle?: Record<string, string>
  localizedDescription?: Record<string, string>
  localizedLabel?: Record<string, string>
  prompt?: unknown
  tokens?: unknown
  files?: DesignFileRef[]
  /** 设计系统详情正文；模板不返回 */
  content?: string
  metadata?: unknown
  downloadUrl?: string
  templateKind?: 'bundle' | 'prompt'
  downloadable?: boolean
  hasSkill?: boolean
  skillPath?: string
}

export interface DesignTaxonomyTerm {
  id: string
  name: string
  localizedName: Record<string, string>
  parent_id?: string
  count: number
  provenance?: {
    source_id: string
    upstream_id: string
    upstream_digest?: string
    upstream_asset_snapshot_id?: string
    upstream_url?: string
  }
}

export interface DesignTaxonomy {
  modes: DesignTaxonomyTerm[]
  categories: DesignTaxonomyTerm[]
  mode_categories: { mode_id: string; category_id: string }[]
  resource_categories: { kind: string; id: string; mode_id: string; category_id: string }[]
}

export interface DesignResourcesConfig {
  schema_version: 1
  /** 服务端 omitempty：respub 来源缺失时无法校验发布者，必须拒绝使用 respub */
  publisher_id?: string
  respub: { base_url: string } | null
  monkeyai: {
    base_url: string
    available: boolean
    snapshot: {
      publisher_id: string
      release_id: string
      schema_version: 1
      digest_schema: 'design-content-v1'
    } | null
  }
}

/**
 * 内置的云端设计资源 base。客户端先用服务端签发的短期 token 探测这里；
 * 探测失败才去读服务端 config，所以这个地址不能依赖服务端下发。
 */
export const DEFAULT_DESIGN_RESPUB_BASE_URL = 'https://hub.monkeycode-ai.com/api/design'

/**
 * 匿名公开设计目录（design-prompt / OhMyInspire）的 base。
 * 只有拿不到 hub 凭据、或 hub 明确拒绝这把 token 时才用它，不需要任何鉴权。
 */
export const DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL = 'https://design-prompt.app.baizhi.cloud/openapi/v1'

export interface DesignTokenRequest {
  machine_id: string
  target: 'respub' | 'monkeyai-media'
}

export interface DesignShortToken {
  token: string
  /** RFC3339 */
  expires_at: string
}

export interface DesignCatalogRequest {
  designType?: DesignType
  query?: string
  mode?: string
  category?: string
  resource?: 'style' | 'design-system'
  context?: string
}

export interface DesignCatalogDetailRequest {
  id: string
}

/** 当前实际使用哪个设计资源来源：在线 hub、匿名公开目录、服务端快照，或全部不可用时的内置资源。 */
export type DesignCatalogOrigin = 'respub' | 'ohmyinspire' | 'monkeyai' | 'bundled'

export interface DesignCatalog {
  templates: DesignCatalogItem[]
  designSystems: DesignCatalogItem[]
  styles?: DesignCatalogItem[]
  /** Whether the full OhMyInspire MCP catalog is available to the agent. */
  ohMyInspireMcpConnected: boolean
  /** 本次目录实际使用的来源；缺省表示尚未确定 */
  resourceSource?: DesignCatalogOrigin
  error?: string
}

export interface DesignTaskSelection {
  /** Absent when the user selected the general design workspace without choosing an artifact type. */
  designType?: DesignType
  designTypeSource?: 'user'
  /** First-turn default chosen by the user; later explicit requests may switch artifact type. */
  initialArtifactType?: string
  /** The client always sends an explicit object or null. */
  templateRef: DesignResourceRef | null
  /** The client always sends an explicit object or null. */
  designSystemRef: DesignResourceRef | null
  /** Optional for older clients and non-prototype tasks. */
  styleRef?: DesignResourceRef | null
  mediaModelId: string | null
}

export interface DesignSnapshotState {
  localVersion: number
  remoteVersion: number
  status: 'local' | 'syncing' | 'synced' | 'error'
  error?: string
}

export interface DesignTaskState extends DesignTaskSelection {
  /** 设计偏好文件的持久修订，独立于画布。 */
  revision?: number
  /** First prototype generation is gated until the user selects a style or explicitly delegates the choice. */
  styleDecision?: 'selected' | 'skipped'
  phase: DesignTaskPhase
  designSessionId: string
  /** Local canvas identity is independent from the agent session. Missing on legacy sessions. */
  canvasId?: string
  contractDigest?: string
  localDesignPath: string
  snapshot: DesignSnapshotState
  workflowStep?: string
  workflowMessage?: string
  releaseId?: string
  applicationWorkspace?: string
  provider: { status: 'unavailable' | 'connecting' | 'ready' | 'error'; message?: string }
}

export const DESIGN_AGENT_TOOL_ALLOWLIST = [
  'get_design_brief_schema',
  'validate_design_brief',
  'prepare_design_pipeline',
  'get_next_design_step',
] as const
