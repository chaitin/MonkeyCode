/**
 * [INPUT]: 依赖协议包的领域类型、文件引用验证、图片状态/错误契约与常量。
 * [OUTPUT]: 导出桌面分镜确认问题模板。导出显式交付与展示回执契约；提供知识库、云电脑控制面、设备与终端、设计画布及媒体制作契约的公共导出。 导出目标契约、默认预算设置与快照排序。 导出 SessionGoalSummary。 导出专家依赖类型、导入进度与客户端配色契约。
 * [POS]: 各客户端共享的协议入口，导出单段/多段引用及批注目标证据的转换与校验。
 * 登录失败前缀供桌面宿主写入、渲染窗口识别。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 客户端 ↔ 运行时（ACP 扩展）、main ↔ renderer（IPC contracts）的类型与 schema 放这里。
export type { SessionDeliverable, SessionDelivery, SessionDeliveryNotification, DeliveryPresentation } from './deliverables'
export * from './client-theme.ts'
export * from './client-updates.ts'
export * from './capability-policy.ts'
export * from './capability-writes.ts'
export * from './design-remote.ts'
export * from './environments.ts'
export * from './image-processing.ts'
export * from './knowledge-bases.ts'
export { DIRECTORY_PAGE_ENTRIES, DIRECTORY_PATH_BYTES, checkedDirectoryPage, checkedDirectoryCreated } from './directories.ts'
export type { DirectoryRequest, DirectoryCreateRequest, DirectoryCreated, DirectoryChoice, DirectorySupport, DirectoryPage } from './directories'
export { configReadRevision, CONFIG_RESOURCE_READ_METHODS, isConfigResourceRead } from './config-reads.ts'
export { latestGoal } from './goal.ts'
export type { GoalPreferences, SessionGoal, SessionGoalSummary, SessionGoalRequest, SessionGoalResult } from './goal'
export { BROWSER_ANNOTATION_LIMITS, isBrowserAnnotation, isBrowserAnnotationTarget, browserAnnotationText } from './browser-annotations.ts'
export type { BrowserAnnotation, BrowserAnnotationItem, BrowserAnnotationRect, BrowserAnnotationTarget } from './browser-annotations'
export { SESSION_STATE_DETAIL_FIELDS } from './sessions.ts'
export { parseInteractionReference, checkedInteractionBody, INTERACTION_ANSWER_MAX_BYTES, assertInteractionAnswerSize } from './interactions.ts'
export type { InteractionReference, InteractionBody } from './interactions'
export { RESOURCE_WRITE_MAX_BYTES, isResourceWriteMethod, isResourceWriteRequest, checkedResourceWriteReceipt } from './resource-writes.ts'
export type { ResourceWriteKind, ResourceWriteMethod, ResourceWriteReceipt, ResourceWriteSupport } from './resource-writes'
export type { ConfigReadReference, ConfigReadSupport } from './config-reads'
export { parseDeviceIdentity, parseDeviceTarget, parseDeviceFileRef, deviceKey, deviceFileKey, sameDevice, DEVICE_UUID_PATTERN, DEVICE_IDENTITY_SCHEMA, DEVICE_TARGET_SCHEMA, DEVICE_FILE_REF_SCHEMA } from './devices.ts'
export type { DeviceIdentity, DeviceTarget, DeviceFileRef } from './devices.ts'
export type { DeviceFileLink, FilePurpose, FileLinkSupport, FileLinkRequest } from './files'
export { checkedDeviceFileLink } from './files.ts'
export type { RemoteDevice, DeviceDirectory, DeviceTicket } from './device-directory.ts'
export { isDeviceAlias } from './device-directory.ts'
export type { RemoteServicePhase, DeviceExecutionState, RemoteServiceStatus } from './remote-service.ts'
export type { OperationState, OperationSupport, OperationRecord, QueueOperationReceipt, InteractionAnswerRequest, InteractionAnswerReceipt, CancellationTarget } from './operations.ts'
export { UPLOAD_FILE_BYTES_MAX, DESIGN_IMPORT_BYTES_MAX, DESIGN_EXPORT_BYTES_MAX, uploadFileLimit, UPLOAD_CHUNK_BYTES_MAX, UPLOAD_SOURCE_PREFIX, uploadSourceId, parseUploadRequest, parseUploadSnapshot } from './uploads.ts'
export type { UploadPurpose, UploadRequest, UploadSnapshot, UploadSupport, UploadIdentity, UploadCompleteRequest, UploadedAttachment, ReferencedAttachment } from './uploads'
export { DEVICE_TUNNEL_VERSION, DEVICE_PROOF_PURPOSE, DEVICE_HANDSHAKE_BYTES, DEVICE_CHALLENGE_TTL_MS, DEVICE_PROTOCOL_VERSIONS_MAX, DEVICE_PROTOCOL_VERSION_MAX, DEVICE_HELLO_SCHEMA, DEVICE_CHALLENGE_SCHEMA, DEVICE_PROOF_SCHEMA, parseDeviceHello, parseDeviceChallenge, parseDeviceProof, deviceProofInput } from './device-tunnel.ts'
export type { DeviceHello, DeviceChallenge, DeviceProof, DeviceProtocols } from './device-tunnel.ts'
export const PROTOCOL_VERSION = '0.1.0'
export type { CreditAmount, CreditAccount, BillingCategory, BillingMode, CreditEntryType, OpenEnum, BillingPolicy, BillingOverview, CreditEntry, CreditEntriesQuery, CreditEntriesPage, BillingIssue, BillingResult } from './billing'
export { BILLING_CATEGORIES, BILLING_MODES, CREDIT_ENTRY_TYPES, creditUnits, isCreditAmount, isBillingTimestamp } from './billing.ts'
export type { FeedbackCategory, FeedbackPlatform, FeedbackImageType, FeedbackSubmitRequest, FeedbackAttachment, FeedbackSubmission, FeedbackIssue, FeedbackResult } from './feedback'
export { FEEDBACK_CATEGORIES, FEEDBACK_PLATFORMS, FEEDBACK_IMAGE_TYPES, FEEDBACK_CONTENT_MAX, FEEDBACK_IMAGES_MAX, FEEDBACK_IMAGE_BYTES_MAX, FEEDBACK_IMAGES_TOTAL_BYTES_MAX, FEEDBACK_RATING_MIN, FEEDBACK_RATING_MAX, FEEDBACK_IDEMPOTENCY_KEY, parseFeedbackImage } from './feedback.ts'
export type { ToolFilter, ConnectorProviderRef, LocalExpertDefinition, ResourcePreferences, ResourcePreferenceChange, DefaultResourceChange, RuntimeResourceItem, ResourceSnapshot, CapabilityIndexStatus, RemovedSkill, SessionResourceState, ExpertSummary, ConversationRule, SkillCommand } from './runtime-resources'
export { connectorServerKey, isInfrastructureTool, migrateToolFilter } from './runtime-resources.ts'
export { ROOT_GROUP_ID } from './resources.ts'
export type { ExpertDependencyKind, ExpertImportPreview, ExpertImportResult, ExpertImportProgress } from './resources'
export { isProductionRecord, parseProduction, productionStoryboardPlanScope, productionDependencyIds, productionOutput, productionState, productionRoot, productionNeedsApproval, productionResultUnknown } from './production.ts'
export { productionVideoInput, productionVideoCapturable, productionVideoDecision, productionVideoTail, productionVideoOrder, productionPreviousVideo, productionTailCaptureMs, sameProductionVideoInput } from './production-video-review.ts'
export type { ProductionVideoInput, ProductionVideoReview, ProductionVideoAttempt } from './production-video-review.ts'
export { validProductionRevisionPlan, validProductionRevisionFrameInput, sameProductionRevisionFrame, productionOriginalFirstFrame } from './production-revision.ts'
export type { ProductionRevision, ProductionRevisionPlan, ProductionRevisionFrame, ProductionRevisionFrameInput } from './production-revision.ts'
export { productionStartVideo, productionStartMatches } from './production-start.ts'
export type { ProductionStartChoice } from './production-start.ts'
export { productionContinuityIssues, productionBlockingContinuityIssues, productionMediaPrompt, productionFirstFrame } from './production-continuity.ts'
export type { ProductionContinuity, ProductionContinuityIssue } from './production-continuity.ts'
export { productionContentDuration, productionDurationSource, productionDurationRecommendationState, productionPacingWarnings, validDurationRecommendation, normalizeScriptTargetDuration } from './production-duration.ts'
export type { ProductionDurationRecommendation } from './production-duration.ts'
export type { CanvasProduction, ProductionOperationKind, ProductionJob, ProductionJobKind, ProductionMedia, ProductionReference } from './production.ts'
export { storyboardQuestion, type StoryboardDecision, productionQuestionMatches, productionDurationAnswer, productionEstimate, productionQuestionOptionLimit, validProductionVideoSettings } from './production-confirmation.ts'
export type { ProductionQuestion, ProductionConfirmation, ProductionVideoSettings } from './production-confirmation.ts'
export { storyboardDuration, normalizeStoryboardDuration, productionDurationIssues, productionTimingState, shotTimingIssues, validProductionDuration, validTimingBudget } from './production-timing.ts'
export type { ProductionTimingBudget, ProductionTimingReview, ProductionTimingIssue } from './production-timing.ts'
export { DESIGN_TYPES, DESIGN_AGENT_TOOL_ALLOWLIST, DEFAULT_DESIGN_RESPUB_BASE_URL, DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL } from './design.ts'
export { MAX_IMAGE_MARKUPS, MAX_IMAGE_MARKUP_POINTS, MAX_IMAGE_MARKUP_TEXT, MAX_MEDIA_PROJECT_MASKS, MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT, MEDIA_PROJECT_BLEND_MODES, MEDIA_PROJECT_EFFECT_PARAMETERS, DESIGN_CANVAS_SCHEMA_VERSION, MAX_CANVAS_BATCH_OPERATIONS, MAX_CANVAS_GROUP_MEMBERS, CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES, CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, DESIGN_CANVAS_TOOLS, DESIGN_CAPABILITY_ID, DESIGN_CANVAS_MCP_NAME, DESIGN_MEDIA_MCP_NAME, DESIGN_UI_MCP_NAME, DESIGN_UI_TOOLS, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_ACTIVITY, DESIGN_JURY_CHANGED, DESIGN_COMMAND_PROGRESS, DESIGN_STATE_CHANGED, DESIGN_MEDIA_STAGES } from './design-canvas.ts'
export type { DesignType, DesignTaskPhase, DesignSourceKind, DesignResourceKind, DesignResourceSource, DesignResourceSnapshot, DesignSnapshotParameter, DesignResourceRef, DesignFileRef, DesignCatalogItem, DesignCatalogRequest, DesignCatalogDetailRequest, DesignCatalog, DesignCatalogOrigin, DesignTaskSelection, DesignSnapshotState, DesignTaskState, DesignTaxonomy, DesignTaxonomyTerm, DesignResourcesConfig, DesignTokenRequest, DesignShortToken } from './design'
export type { CanvasMediaUploadFormat, CanvasExtractedMediaImport, CanvasMediaImportSource, CanvasExportUploadRequest, CanvasDocument, CanvasNodeBase, ImageCanvasNode, ImageMarkup, ImageBrushMarkup, ImageShapeMarkup, ImageTextMarkup, HtmlCanvasNode, VideoCanvasNode, AudioCanvasNode, TextCanvasNode, GroupCanvasNode, CanvasTextStyle, CanvasTextRole, CanvasTextVersion, MediaProjectKind, MediaProjectTrackKind, MediaProjectTransform, MediaProjectMask, MediaProjectChromaKey, MediaProjectBlendMode, MediaProjectSpeedKeyframe, MediaProjectFreezeFrame, MediaProjectSpeedRamp, MediaProjectVolumeKeyframe, MediaProjectMediaClip, MediaProjectTextStyle, MediaProjectTextClip, MediaProjectClip, MediaProjectTrack, MediaProjectCanvasNode, MediaProjectEffect, MediaProjectEffectKind, MediaProjectEffectParameter, MediaProjectTransition, MediaProjectTransitionKind, VideoCanvasVersion, VideoGenerationParameters, VideoTimelineClip, VideoSequenceCanvas, VideoWatermark, VideoAudioTrack, VideoSubtitle, VideoColorLut, VideoColorGrading, CanvasNode, CanvasPoint, CanvasBezierAnchor, CanvasCrop, CanvasNodeCommonPatch, CanvasNodePatch, CanvasAtomicOperation, CanvasOperation, CanvasGetRequest, CanvasGetResponse, CanvasApplyRequest, CanvasApplyResponse, CanvasGenerationInput, CanvasGenerationTask, CanvasMediaRequest, CanvasMediaResponse, CanvasMediaProgressNotification, CanvasSelection, CanvasSelectionSetRequest, CanvasSelectionSetResponse, CanvasCompositeMode, CanvasPreviewLayer, CanvasPreviewRequestNotification, CanvasJuryResult, CanvasChangedNotification, CanvasActivityNotification } from './design-canvas'
// 值导出必须带 .ts 扩展名：运行时在 Node 里直接加载源码，不带扩展名会解析失败；类型导出会被擦除，不受影响
export { MAX_MESSAGE_QUOTE_CHARS, MAX_MESSAGE_QUOTES, isMessageQuote, isMessageQuotes, messageQuotes, messageQuoteFields, withMessageQuotes } from './message-quotes.ts'
export type { MessageQuote, MessageQuoteFields } from './message-quotes'
export { MAX_SOURCE_SELECTIONS, INLINE_SELECTION_CHARS, isSourceSelection, selectionLabel, type SourceSelection } from './file-selection.ts'
export { VIDEO_AUDIO_MAX_TRACKS, videoAudioProjectTracks } from './video-audio.ts'
export { VIDEO_SEQUENCE_MAX_EDGE, videoSequenceCanvas, videoSequenceCrop } from './video-sequence.ts'
export { TOOL_OUTPUT_PREVIEW_CHARS, OUTLINE_TEXT_CHARS, IMAGE_FILE_PATTERN, isImageFile, WORKSPACE_SEARCH_QUERY_MAX, WORKSPACE_SEARCH_LIMIT_DEFAULT, WORKSPACE_SEARCH_LIMIT_MAX, WORKSPACE_REFERENCE_BATCH_MAX, WORKSPACE_REFERENCE_PATH_MAX } from './sessions.ts'
export { MONKEYAI_METHODS, InvalidParams, monkeyaiMethodNames, methodContract, MAX_SESSIONS_DELETE, MAX_MODELS_CREATE } from './methods.ts'
export { ErrorCode, CodedError, errorCode, isErrorCode, LOGIN_FAILURE_PREFIX } from './errors.ts'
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
  SessionStateDetailField,
  SessionStateDetails,
  SessionMessageNotification,
  SessionHistoryChangedNotification,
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
  SessionQueueReceipt,
  SessionFileChange,
  SessionFilePreview,
  WorkspaceFileEntry,
  WorkspaceDirectory,
  WorkspaceChange,
  WorkspaceChanges,
  WorkspaceDiff,
  WorkspaceResolveRequest,
  WorkspaceResolveResult,
  WorkspaceReference,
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
  ResourceShareResult, ResourceShareOutcome, ResourceApprovalReceipt,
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
export { MAX_VIDEO_DURATION_SECONDS, MAX_VIDEO_REFERENCES, VIDEO_RESOLUTIONS, VIDEO_ASPECT_RATIOS, videoConditionMatches, videoParameterConstraint, videoParameterAllowed } from './video-parameters.ts'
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
  UserModelProtocol,
  MediaModelProvider,
  UserVideoModelConfig,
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
export * from './terminal.ts'
export { RUNTIME_ACP_PATH, RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX, REMOTE_ACP_FRAME_BYTES, assertRemoteAcpRequestSize, runtimeAcpTarget, runtimeCapabilityUrl, RUNTIME_DESIGN_RESOURCES_PATH, runtimeDesignResourcesUrl } from './runtime-endpoint.ts'
export type { CapabilityManifest, CapabilityMcpServer, CapabilityProfile, CapabilityRule, CapabilityPhase, CapabilityServerAccess, CapabilitySessionRequest, CapabilityCreateResponse, CapabilityResetRequest, CapabilityStatus, CapabilitiesSnapshot, CapabilityAvailability } from './capabilities'
export { CAPABILITY_SESSION_HEADER, CAPABILITY_MANIFEST_SCHEMA, parseCapabilityManifest, isManifestError } from './capabilities.ts'
export type { ReportingStatus } from './reporting'
