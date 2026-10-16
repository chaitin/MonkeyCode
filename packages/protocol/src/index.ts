/**
 * [INPUT]: 依赖协议包的领域类型与常量。
 * [OUTPUT]: 提供协议公共导出，含画布结构化媒体生成、工程导出分块传输、非破坏性视频调色/LUT 与可定位字幕数据。
 * [POS]: 各客户端共享的协议入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 客户端 ↔ 运行时（ACP 扩展）、main ↔ renderer（IPC contracts）的类型与 schema 放这里。
export const PROTOCOL_VERSION = '0.1.0'
export type { CreditAmount, CreditAccount, BillingCategory, BillingMode, CreditEntryType, OpenEnum, BillingPolicy, BillingOverview, CreditEntry, CreditEntriesQuery, CreditEntriesPage, BillingIssue, BillingResult } from './billing'
export { BILLING_CATEGORIES, BILLING_MODES, CREDIT_ENTRY_TYPES, creditUnits, isCreditAmount, isBillingTimestamp } from './billing.ts'
export type { FeedbackCategory, FeedbackPlatform, FeedbackImageType, FeedbackSubmitRequest, FeedbackAttachment, FeedbackSubmission, FeedbackIssue, FeedbackResult } from './feedback'
export { FEEDBACK_CATEGORIES, FEEDBACK_PLATFORMS, FEEDBACK_IMAGE_TYPES, FEEDBACK_CONTENT_MAX, FEEDBACK_IMAGES_MAX, FEEDBACK_IMAGE_BYTES_MAX, FEEDBACK_IMAGES_TOTAL_BYTES_MAX, FEEDBACK_RATING_MIN, FEEDBACK_RATING_MAX, FEEDBACK_IDEMPOTENCY_KEY, parseFeedbackImage } from './feedback.ts'
export type { ToolFilter, ConnectorProviderRef, LocalExpertDefinition, ResourcePreferences, ResourcePreferenceChange, RuntimeResourceItem, ResourceSnapshot, CapabilityIndexStatus, RemovedSkill, SessionResourceState, ExpertSummary, ConversationRule, SkillCommand } from './runtime-resources'
export { connectorServerKey, isInfrastructureTool, migrateToolFilter } from './runtime-resources.ts'
export { ROOT_GROUP_ID } from './resources.ts'
export { DESIGN_TYPES, DESIGN_AGENT_TOOL_ALLOWLIST } from './design.ts'
export { MEDIA_PROJECT_EFFECT_PARAMETERS, DESIGN_CANVAS_SCHEMA_VERSION, MAX_CANVAS_BATCH_OPERATIONS, MAX_CANVAS_GROUP_MEMBERS, CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES, DESIGN_CANVAS_TOOLS, DESIGN_CAPABILITY_ID, DESIGN_CANVAS_MCP_NAME, DESIGN_MEDIA_MCP_NAME, DESIGN_UI_MCP_NAME, DESIGN_UI_TOOLS, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_ACTIVITY, DESIGN_JURY_CHANGED, DESIGN_STATE_CHANGED, DESIGN_MEDIA_STAGES } from './design-canvas.ts'
export type { DesignType, DesignTaskPhase, DesignResourceRef, DesignCatalogItem, DesignCatalogRequest, DesignCatalogDetailRequest, DesignCatalog, DesignTaskSelection, DesignSnapshotState, DesignTaskState } from './design'
export type { CanvasMediaImportSource, CanvasExportUploadRequest, CanvasDocument, CanvasNodeBase, ImageCanvasNode, HtmlCanvasNode, VideoCanvasNode, AudioCanvasNode, TextCanvasNode, GroupCanvasNode, CanvasTextStyle, CanvasTextRole, CanvasTextVersion, MediaProjectKind, MediaProjectTrackKind, MediaProjectTransform, MediaProjectSpeedKeyframe, MediaProjectFreezeFrame, MediaProjectSpeedRamp, MediaProjectMediaClip, MediaProjectTextStyle, MediaProjectTextClip, MediaProjectClip, MediaProjectTrack, MediaProjectCanvasNode, MediaProjectEffect, MediaProjectEffectKind, MediaProjectEffectParameter, MediaProjectTransition, MediaProjectTransitionKind, VideoCanvasVersion, VideoGenerationParameters, VideoTimelineClip, VideoSequenceCanvas, VideoWatermark, VideoSubtitle, VideoColorLut, VideoColorGrading, CanvasNode, CanvasPoint, CanvasBezierAnchor, CanvasCrop, CanvasNodeCommonPatch, CanvasNodePatch, CanvasAtomicOperation, CanvasOperation, CanvasGetRequest, CanvasGetResponse, CanvasApplyRequest, CanvasApplyResponse, CanvasGenerationInput, CanvasGenerationTask, CanvasMediaRequest, CanvasMediaResponse, CanvasMediaProgressNotification, CanvasSelection, CanvasSelectionSetRequest, CanvasSelectionSetResponse, CanvasCompositeMode, CanvasPreviewLayer, CanvasPreviewRequestNotification, CanvasJuryResult, CanvasChangedNotification, CanvasActivityNotification } from './design-canvas'
// 值导出必须带 .ts 扩展名：运行时在 Node 里直接加载源码，不带扩展名会解析失败；类型导出会被擦除，不受影响
export { VIDEO_SEQUENCE_MAX_EDGE, videoSequenceCanvas, videoSequenceCrop } from './video-sequence.ts'
export { TOOL_OUTPUT_PREVIEW_CHARS, OUTLINE_TEXT_CHARS, IMAGE_FILE_PATTERN, isImageFile, WORKSPACE_SEARCH_QUERY_MAX, WORKSPACE_SEARCH_LIMIT_DEFAULT, WORKSPACE_SEARCH_LIMIT_MAX } from './sessions.ts'
export { MONKEYAI_METHODS, InvalidParams, monkeyaiMethodNames, methodContract, MAX_SESSIONS_DELETE, MAX_MODELS_CREATE } from './methods.ts'
export { ErrorCode, CodedError, errorCode, isErrorCode } from './errors.ts'
export { codePointLength, truncateCodePoints, tailCodePoints, compareCodePoints, compareNames, collapseWhitespace, WHITESPACE } from './text.ts'
export type { LocalMcpServer, MaskedMcpKeys, LocalMcpTestFailure, LocalMcpTestTool, LocalMcpTestResult } from './mcp'
export type { MethodSpec, MethodDirection, MonkeyaiMethodKey, MethodContract, FieldContract } from './methods'
export type {
  SessionStatus,
  SessionPermissionMode,
  ToolStatus,
  StoredToolCall,
  ToolOutputRequest,
  ToolOutputResponse,
  CanvasNodeReference,
  MessagePart,
  CompactionPart,
  ErrorPart,
  SessionCompactResult,
  SessionDeleteOptions,
  SessionsDeleteRequest,
  SessionsDeleteResult,
  ComposerDraft,
  DraftBook,
  DraftTarget,
  SessionParent,
  NotificationTask,
  SessionAgent,
  SessionTask,
  SessionTaskStatus,
  SessionTaskRequest,
  SessionTaskResponse,
  StoredMessage,
  SessionInfo,
  NewSessionOptions,
  EngineMessage,
  SessionEvent,
  SessionHistoryPage,
  HistoryDirection,
  SessionOutline,
  SessionOutlineEntry,
  SessionStateNotification,
  SessionMessageNotification,
  SessionToolProgressNotification,
  SessionToolSummaryNotification,
  SessionUpdatePosition,
  QueuedAttachment,
  QueuedMessage,
  QueueInputAttachment,
  SessionQueue,
  SessionQueueSnapshot,
  SessionQueueRequest,
  SessionQueueResponse,
  SessionFileChange,
  SessionFilePreview,
  WorkspaceFileEntry,
  WorkspaceDirectory,
  WorkspaceChange,
  WorkspaceChanges,
  WorkspaceDiff,
  WorkspaceSearchRequest,
  WorkspaceSearchEntry,
  WorkspaceSearchResult,
} from './sessions'
export type {
  ResourceCategory,
  ResourceOrigin,
  ResourceOwnership,
  ShareResourcesInput,
  ShareableResourceType,
  GroupSummary,
  ShareTargets,
  ResourceRecipients,
  ResourceGrant,
  UserResource,
  UserRuleInput,
  UserRule,
  UserSkillInput,
  SkillManifest,
  SkillContent,
  SkillTags,
  LocalizedText,
  ResourceTag,
  ResourceTags,
  ResourceImage,
  ResourceImageKind,
  SkillPackageState,
  SkillPackageStatus,
  SkillPackagesChanged,
  SkillCatalogItem,
  SkillImportSource,
  UserSkill,
  ConnectorDependency,
  UserExpertInput,
  UserExpert,
  ExpertDetailsView,
  UserConnectorInput,
  OAuthConnectionConfig,
  CredentialInput,
  CredentialPatch,
  ConnectorCredential,
  CredentialDetail,
  AgentCredential,
  AgentConnector,
  ResourceIssue,
  ResolveResourcesInput,
  UserConnector,
  ManagedResources,
  ResourceInputs,
  ManagedResourceType,
  ResourceDetail,
  ConnectorAuthorization,
  ConnectorAuthorizationStatus,
  ConnectorTestResult,
  MCPTool,
  MCPGateway,
} from './resources'
export { CHAT_PROTOCOLS, UPSTREAM_REASONS, isChatModel } from './models.ts'
export type {
  AgentModel,
  CatalogModelProtocol,
  ChatModelListing,
  ModelCapabilities,
  ModelDirectory,
  ModelKind,
  ModelListing,
  ModelProtocol,
  TextModelProtocol,
  ImageModelConfig,
  ImageModelPricing,
  VideoMode,
  VideoModelConfig,
  VideoModelPricing,
  ModelThinking,
  ThinkingEffort,
  UserModel,
  UserModelInput,
  CreateUserModelInput,
  DiscoverModelsInput,
  DiscoveredModel,
  DiscoverModelsResult,
  ModelCreateResult,
  ModelTestRequest,
  ModelTestResult,
  TestModelInput,
  TestSavedModelInput,
  UpstreamReason,
  UserSummary,
  SearchUsersResponse,
  GatewayKey,
  ConfigStatus,
} from './models'
export type { Project, ProjectInput, ProjectUpdate, ProjectMove, ProjectSort } from './projects'
export { PROJECT_SORTS, DEFAULT_PROJECT_SORT, isProjectSort } from './projects.ts'
export type { RuntimeEndpoint } from './runtime-endpoint'
export { RUNTIME_ACP_PATH, RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX, runtimeAcpTarget, runtimeCapabilityUrl } from './runtime-endpoint.ts'
export type { CapabilityManifest, CapabilityMcpServer, CapabilityProfile, CapabilityRule, CapabilityPhase, CapabilityServerAccess, CapabilitySessionRequest, CapabilityCreateResponse, CapabilityResetRequest, CapabilityStatus, CapabilitiesSnapshot, CapabilityAvailability } from './capabilities'
export { CAPABILITY_SESSION_HEADER, CAPABILITY_MANIFEST_SCHEMA, parseCapabilityManifest, isManifestError } from './capabilities.ts'
export type { ReportingStatus } from './reporting'
