/**
 * [INPUT]: 依赖项目目录校验原因、协议错误码、RPC 错误信封、设备授权原因、界面翻译函数与调用方可见的连接器目录。
 * [OUTPUT]: 翻译 GIF 展开与序列保存的执行端原因；根据图片错误执行端原因展示降级文案； 提供错误解包、已报告标记与本地化；技能校验保留专家依赖名称及拒绝摘要，专家头像和知识库图标错误说明格式、大小、存储或服务端支持缺口。 目标控制与执行停止原因码提供可操作提示，只识别已知的行首引擎错误，不匹配正文中的码。 上游模型响应按 JSON 的 error/message 解包并保留原文，提示更换已失效的图片模型；运行时 model_unavailable 提示更换模型或刷新目录。
 * 会话决定的回执待确认与已确定的问答分别提示重发原选择。思考档位错误按当前语言列出执行端返回的选项，空列表显示「无」。
 * [POS]: 界面错误展示边界。设计素材准备失败时保留资源类型与 ID，翻译签发原因。知识库详情读取被拒时显示设备访问提示。会话通知和转录共用模型重试摘要，调用方保留诊断原文。
 * expertConnectorFailure 按目录名称解释专家必需连接器错误。专家不可用时提示改选角色，版本更新时提示刷新目录。内置知识库引向知识库设置。friendlyError 可用同一目录展示恢复回执。
 * 登录子进程的已知原因使用登录词表，未知原因按原文插入。
 * 桌面安全存储的原因码区分系统凭据存储、Linux 密钥环和 WSL 会话。
 * 更新源配置错误、安装未就绪与数据位置变更按各自原因码展示。
 * 音视频分离按失败发生时的语言区分源音轨、WAV 转换和无声视频写入。
 * 账号能力缺失仅匹配旧宿主准入错误或 RPC 方法缺失。
 * 分镜内容已变更时提示核对当前镜头清单。
 * 引用备份、批注能力和分镜确认的原因在展示时翻译。提交回答失败时保留执行端返回的详情。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MediaExportError } from './media-export-error.ts'
import { ErrorCode, errorCode, imageCapabilityFailure, KNOWLEDGE_BASE_CONNECTOR_ID, LOGIN_FAILURE_PREFIX } from '@monkeyai/protocol'

/** 账号 RPC 缺失有两种回执：旧 runtime 返回 -32601，旧桌面宿主在 IPC 准入阶段拒绝。 */
export function isMissingAccountMethod(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  return ('code' in error && error.code === -32601)
    || ('message' in error && error.message === "Error invoking remote method 'account:request': Error: invalid_request")
}

/** Unwrap ACP's generic envelope and Electron's IPC prefix without showing stacks. */
export function errorMessage(error: unknown): string {
  const seen = new Set<unknown>()
  const unwrap = (value: unknown, depth: number): string => {
    if (depth > 5 || value == null || seen.has(value)) return ''
    seen.add(value)
    if (typeof value === 'string') return value.replace(/^Error invoking remote method '[^']+': /, '').replace(/^(?:OAuthError|CodedError|Error): /, '').trim()
    if (typeof value !== 'object') return ''
    const object = value as { message?: unknown; data?: unknown; details?: unknown; reason?: unknown }
    const message = typeof object.message === 'string' ? unwrap(object.message, depth + 1) : ''
    // 运行时的 "Invalid params" / "Invalid request" 信封本身不说明原因，真正的原因码在 data.reason 里
    if (message && !/^(?:Internal error|Invalid params|Invalid request|Unknown error|Error)$/i.test(message)) return message
    const data = unwrap(object.data, depth + 1) || unwrap(object.details, depth + 1)
    return data || (typeof object.reason === 'string' ? object.reason : message)
  }
  return unwrap(error, 0) || 'Unknown error'
}

/** 从模型错误的 JSON 包装中取出 message 原文；不翻译、不推断原因，完整响应由调用方保留。 */
export function upstreamErrorMessage(raw: string): string | undefined {
  let value: unknown = raw.replace(/^API error \d{3}[^:\r\n]*:\s*/, '')
  let message: string | undefined
  // 网关可能把上游 JSON 再编码成 error.message 字符串；只沿明确的 error / message 字段解包。
  for (let depth = 0; depth < 12; depth++) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value) }
      catch { return message }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const object = value as { error?: unknown; message?: unknown }
      if (typeof object.error === 'string' || (object.error && typeof object.error === 'object')) {
        value = object.error
      } else if (typeof object.message === 'string') {
        message = object.message
        value = message
      } else return message
    } else return message
  }
  return message
}

/** A turn failure already emitted a session notification, but must still restore the draft. */
export class ReportedError extends Error {
  readonly reported = true
}

export function isReportedError(error: unknown): boolean {
  return error instanceof ReportedError
}

/** 用户可能看到的错误码及其文案键；不在表里的码退回原始文案展示 */
const CODE_KEYS: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.imageProcessingUnavailable]: 'imageProcessing.unavailable',
  [ErrorCode.imageVectorizationUnavailable]: 'imageProcessing.vectorization',
  [ErrorCode.configurationConflict]: 'errors.codes.configuration_conflict',
  [ErrorCode.configurationVersionRequired]: 'errors.codes.configuration_version_required',
  [ErrorCode.remoteRequestTooLarge]: 'errors.codes.remote_request_too_large',
  [ErrorCode.interactionAnswerTooLarge]: 'errors.codes.interaction_answer_too_large',
  [ErrorCode.sessionReadsUnavailable]: 'errors.codes.session_reads_unavailable',
  [ErrorCode.sessionReadFailed]: 'errors.codes.session_read_failed',
  [ErrorCode.sessionReadTooLarge]: 'errors.codes.session_read_too_large',
  [ErrorCode.sessionReadBusy]: 'errors.codes.session_read_busy',
  [ErrorCode.historySyncOverflow]: 'errors.codes.history_sync_overflow',
  [ErrorCode.defaultResourceChangesUnavailable]: 'errors.codes.default_resource_changes_unavailable',
  [ErrorCode.configReadsUnavailable]: 'errors.codes.config_reads_unavailable',
  [ErrorCode.configReadFailed]: 'errors.codes.config_read_failed',
  [ErrorCode.configReadTooLarge]: 'errors.codes.config_read_too_large',
  [ErrorCode.configReadBusy]: 'errors.codes.config_read_busy',
  [ErrorCode.interactionReadsUnavailable]: 'errors.codes.interaction_reads_unavailable',
  [ErrorCode.interactionReadFailed]: 'errors.codes.interaction_read_failed',
  [ErrorCode.interactionReadTooLarge]: 'errors.codes.interaction_read_too_large',
  [ErrorCode.interactionReadBusy]: 'errors.codes.interaction_read_busy',
  [ErrorCode.resourceWritesUnavailable]: 'errors.codes.resource_writes_unavailable',
  [ErrorCode.resourceWritesBusy]: 'errors.codes.resource_writes_busy',
  [ErrorCode.resourceWriteTooLarge]: 'errors.codes.resource_write_too_large',
  [ErrorCode.invalidCancelTarget]: 'errors.codes.invalid_cancel_target',
  [ErrorCode.acpTimeout]: 'errors.timeout',
  [ErrorCode.runtimeFailed]: 'errors.runtimeFailed',
  [ErrorCode.runtimeNotReady]: 'errors.codes.runtime_not_ready',
  [ErrorCode.runtimeExited]: 'errors.codes.runtime_exited',
  [ErrorCode.runtimeStopped]: 'errors.codes.runtime_stopped',
  [ErrorCode.runtimeDownloadFailed]: 'errors.codes.runtime_download_failed',
  [ErrorCode.runtimeDownloadInvalid]: 'errors.codes.runtime_download_invalid',
  [ErrorCode.runtimeReleaseChanged]: 'errors.codes.runtime_release_changed',
  [ErrorCode.deviceTargetChanged]: 'errors.codes.device_target_changed',
  [ErrorCode.deviceStorageUnavailable]: 'errors.codes.device_storage_unavailable',
  [ErrorCode.operationStorageUnavailable]: 'errors.codes.operation_storage_unavailable',
  [ErrorCode.operationPending]: 'errors.codes.operation_pending',
  [ErrorCode.operationsUnavailable]: 'errors.codes.operations_unavailable',
  [ErrorCode.operationsBusy]: 'errors.codes.operations_busy',
  [ErrorCode.outcomeUnknown]: 'errors.codes.outcome_unknown',
  [ErrorCode.invalidOperationResponse]: 'errors.codes.invalid_operation_response',
  [ErrorCode.recoveryDraftExists]: 'errors.codes.recovery_draft_exists',
  [ErrorCode.invalidDeviceTicket]: 'errors.codes.invalid_device_ticket',
  [ErrorCode.deviceOffline]: 'errors.codes.device_offline',
  [ErrorCode.remoteAccessUnsupported]: 'errors.codes.remote_access_unsupported',
  [ErrorCode.remoteAccessUnavailable]: 'errors.codes.remote_access_unavailable',
  [ErrorCode.remoteHostUnsupported]: 'errors.codes.remote_host_unsupported',
  [ErrorCode.invalidDeviceTarget]: 'errors.codes.invalid_device_target',
  [ErrorCode.invalidDeviceFileRef]: 'errors.codes.invalid_device_file_ref',
  [ErrorCode.invalidFileLink]: 'errors.codes.invalid_file_link',
  [ErrorCode.fileGrantExpired]: 'errors.codes.file_grant_expired',
  [ErrorCode.fileAccessDenied]: 'errors.codes.file_access_denied',
  [ErrorCode.fileUnavailable]: 'errors.codes.file_unavailable',
  [ErrorCode.fileReadFailed]: 'errors.codes.file_read_failed',
  [ErrorCode.fileChanged]: 'errors.codes.file_changed',
  [ErrorCode.fileDownloadFailed]: 'errors.codes.file_download_failed',
  [ErrorCode.fileDownloadMissing]: 'errors.codes.file_download_missing',
  [ErrorCode.fileTransferBusy]: 'errors.codes.file_transfer_busy',
  [ErrorCode.remoteFilesUnavailable]: 'errors.codes.remote_files_unavailable',
  [ErrorCode.directoriesUnavailable]: 'errors.codes.directories_unavailable',
  [ErrorCode.invalidDirectoryResponse]: 'errors.codes.invalid_directory_response',
  [ErrorCode.directoryPathInvalid]: 'errors.codes.directory_path_invalid',
  [ErrorCode.directoryUnavailable]: 'errors.codes.directory_unavailable',
  [ErrorCode.directoryChanged]: 'errors.codes.directory_changed',
  [ErrorCode.directoryBusy]: 'errors.codes.directory_busy',
  [ErrorCode.directoryTimeout]: 'errors.codes.directory_timeout',
  [ErrorCode.directoryNameInvalid]: 'errors.codes.directory_name_invalid',
  [ErrorCode.directoryExists]: 'errors.codes.directory_exists',
  [ErrorCode.directoryPermissionDenied]: 'errors.codes.directory_permission_denied',
  [ErrorCode.directoryCreateFailed]: 'errors.codes.directory_create_failed',
  [ErrorCode.invalidUploadResponse]: 'errors.codes.invalid_upload_response',
  [ErrorCode.invalidUploadRequest]: 'errors.codes.invalid_upload_request',
  [ErrorCode.uploadsUnavailable]: 'errors.codes.uploads_unavailable',
  [ErrorCode.uploadBusy]: 'errors.codes.upload_busy',
  [ErrorCode.uploadTooLarge]: 'errors.codes.upload_too_large',
  [ErrorCode.uploadSourceUnavailable]: 'errors.codes.upload_source_unavailable',
  [ErrorCode.uploadSourceChanged]: 'errors.codes.upload_source_changed',
  [ErrorCode.uploadSourceQuota]: 'errors.codes.upload_source_quota_exceeded',
  [ErrorCode.uploadOffsetMismatch]: 'errors.codes.upload_offset_mismatch',
  [ErrorCode.uploadTransferFailed]: 'errors.codes.upload_transfer_failed',
  [ErrorCode.uploadStorageUnavailable]: 'errors.codes.upload_storage_unavailable',
  [ErrorCode.noActiveAccount]: 'errors.codes.no_active_account',
  [ErrorCode.loginTimeout]: 'errors.codes.login_timeout',
  [ErrorCode.certificateUntrusted]: 'login.certificateUntrusted',
  [ErrorCode.unknownAccount]: 'errors.codes.unknown_account',
  [ErrorCode.credentialsLocked]: 'errors.codes.credentials_locked',
  [ErrorCode.secureStorageUnavailable]: 'errors.codes.secure_storage_unavailable',
  [ErrorCode.linuxSecureStorageUnavailable]: 'errors.codes.linux_secure_storage_unavailable',
  [ErrorCode.wslSecureStorageUnavailable]: 'errors.codes.wsl_secure_storage_unavailable',
  [ErrorCode.credentialsUnreadable]: 'errors.codes.credentials_unreadable',
  [ErrorCode.updateNotAvailable]: 'errors.codes.update_not_available',
  [ErrorCode.invalidUpdateSource]: 'errors.codes.invalid_update_source',
  [ErrorCode.updateNotReady]: 'errors.codes.update_not_ready',
  [ErrorCode.updateInProgress]: 'errors.codes.update_in_progress',
  [ErrorCode.dataMigrationPending]: 'errors.codes.data_migration_pending',
  [ErrorCode.updateSessionEnding]: 'errors.codes.update_session_ending',
  [ErrorCode.workspaceHostUnavailable]: 'errors.codes.workspace_host_unavailable',
  [ErrorCode.browserUnavailable]: 'errors.codes.browser_unavailable',
  [ErrorCode.chromeImportUnavailable]: 'errors.codes.chrome_import_unavailable',
  [ErrorCode.htmlPreviewUnavailable]: 'errors.codes.html_preview_unavailable',
  [ErrorCode.terminalExited]: 'errors.codes.terminal_exited',
  [ErrorCode.terminalNotFound]: 'errors.codes.terminal_not_found',
  [ErrorCode.terminalUnavailable]: 'errors.codes.terminal_unavailable',
  [ErrorCode.terminalConflict]: 'errors.codes.terminal_conflict',
  [ErrorCode.terminalStaleInstance]: 'errors.codes.terminal_stale_instance',
  [ErrorCode.terminalControlChanged]: 'errors.codes.terminal_control_changed',
  [ErrorCode.terminalHistoryLost]: 'errors.codes.terminal_history_lost',
  [ErrorCode.terminalLimitReached]: 'errors.codes.terminal_limit_reached',
  [ErrorCode.terminalProtocolFailed]: 'errors.codes.terminal_protocol_failed',
  [ErrorCode.terminalCleanupFailed]: 'errors.codes.terminal_cleanup_failed',
  [ErrorCode.invalidTerminalInput]: 'errors.codes.invalid_terminal_input',
  [ErrorCode.invalidTerminalSize]: 'errors.codes.invalid_terminal_size',
  [ErrorCode.invalidTerminalSequence]: 'errors.codes.invalid_terminal_sequence',
  [ErrorCode.invalidTerminalAttachment]: 'errors.codes.invalid_terminal_attachment',
  [ErrorCode.attachmentNotLocal]: 'errors.codes.attachment_not_local',
  [ErrorCode.attachmentUnavailable]: 'errors.codes.attachment_unavailable',
  [ErrorCode.attachmentNotFile]: 'errors.codes.attachment_not_file',
  [ErrorCode.attachmentPasteFailed]: 'errors.codes.attachment_paste_failed',
  [ErrorCode.attachmentHostOutdated]: 'errors.codes.attachment_host_outdated',
  [ErrorCode.logsOpenFailed]: 'errors.codes.logs_open_failed',
  [ErrorCode.resourceRevisionConflict]: 'errors.codes.resource_revision_conflict',
  [ErrorCode.captureFailed]: 'errors.codes.capture_failed',
  [ErrorCode.dataLocationLocked]: 'errors.codes.data_location_locked',
  [ErrorCode.dataLocationUnchanged]: 'errors.codes.data_location_unchanged',
  [ErrorCode.dataLocationNested]: 'errors.codes.data_location_nested',
  [ErrorCode.dataLocationNotEmpty]: 'errors.codes.data_location_not_empty',
  [ErrorCode.dataLocationNotWritable]: 'errors.codes.data_location_not_writable',
  [ErrorCode.dataLocationNoSpace]: 'errors.codes.data_location_no_space',
  [ErrorCode.dataLocationNetwork]: 'errors.codes.data_location_network',
  [ErrorCode.dataLocationReserved]: 'errors.codes.data_location_reserved',
  [ErrorCode.dataLocationExpired]: 'errors.codes.data_location_expired',
  [ErrorCode.dataLocationUnavailable]: 'errors.codes.data_location_unavailable',
  [ErrorCode.dataLocationCopyFailed]: 'errors.codes.data_location_copy_failed',
  [ErrorCode.dataLocationVerifyFailed]: 'errors.codes.data_location_verify_failed',
  [ErrorCode.dataLocationCancelled]: 'errors.codes.data_location_cancelled',
  [ErrorCode.dataLocationNotData]: 'errors.codes.data_location_not_data',
  [ErrorCode.dataLocationBusy]: 'errors.codes.data_location_busy',
  [ErrorCode.dataLocationUnsupported]: 'errors.codes.data_location_unsupported',
  [ErrorCode.dataLocationRecord]: 'errors.codes.data_location_record',
  [ErrorCode.dataLocationInUse]: 'errors.codes.data_location_in_use',
  [ErrorCode.invalidPath]: 'errors.codes.invalid_path',
}

/** 运行时 RPC 信封中的业务原因码也可经宿主 IPC 以错误消息传递。 */
const REASON_KEYS: Record<string, string> = {
  expert_version_changed: 'errors.codes.directory_changed',
  interaction_answer_pending: 'session.retryPendingAnswer',
  interaction_answer_saved: 'session.retrySavedAnswer',
  canvas_extract_start: 'videoEdit.extraction.startFailed',
  canvas_extract_format: 'videoEdit.extraction.format',
  canvas_extract_read: 'videoEdit.extraction.read',
  canvas_extract_no_audio: 'videoEdit.extraction.noAudio',
  canvas_extract_no_video: 'videoEdit.extraction.noVideo',
  canvas_extract_range: 'videoEdit.extraction.range',
  canvas_extract_decoder: 'videoEdit.extraction.decoder',
  canvas_extract_wav: 'videoEdit.extraction.wav',
  canvas_extract_no_samples: 'videoEdit.extraction.noSamples',
  canvas_extract_silent: 'videoEdit.extraction.silentFailed',
  production_session_expired: 'whiteboard.review.sessionExpired',
  production_confirmation_retired: 'whiteboard.review.retired',
  production_confirmation_changed: 'whiteboard.review.changed',
  production_answer_unverified: 'whiteboard.review.unverified',
  invalid_production_answer: 'whiteboard.review.invalidAnswer',
  invalid_canvas_gif_target: 'videoEdit.importFrames.invalidGif',
  invalid_canvas_gif_range: 'videoEdit.importFrames.invalidRange',
  canvas_gif_timeline_too_large: 'videoEdit.importFrames.gifLarge',
  invalid_canvas_gif_frames: 'videoEdit.importFrames.decodeFailed',
  canvas_gif_expansion_required: 'videoEdit.importFrames.confirmFirst',
  invalid_canvas_video_clips: 'videoEdit.importFrames.invalidSequence',
  invalid_canvas_video_target: 'videoEdit.importFrames.invalidTarget',
  canvas_video_timeline_changed: 'videoEdit.gif.changed',
  device_revoked: 'settings.devices.connectionNotAuthorized',
  design_forbidden: 'design.resourceFailure.permissions',
  design_unauthorized: 'design.resourceFailure.unauthorized',
  kb_avatar_invalid: 'settings.knowledgeBases.avatar.invalidImage',
  kb_avatar_too_large: 'settings.knowledgeBases.avatar.processedTooLarge',
  kb_avatar_unavailable: 'settings.knowledgeBases.avatar.serverUnavailable',
  kb_form_invalid: 'settings.knowledgeBases.avatar.invalidForm',
  quote_recovery_storage_unavailable: 'quote.recoveryStorage',
  quote_runtime_unsupported: 'quote.unavailable',
  annotation_runtime_unsupported: 'webAnnotation.draftUnsupported',
  expert_avatar_invalid: 'settings.experts.avatar.invalidImage',
  expert_avatar_too_large: 'settings.experts.avatar.processedTooLarge',
  expert_avatar_unsupported: 'settings.experts.avatar.serverUnsupported',
  expert_knowledge_unsupported: 'settings.experts.knowledgeUnavailable',
  expert_knowledge_unavailable: 'settings.experts.knowledgeUnavailable',
  expert_avatar_runtime_unsupported: 'settings.experts.avatar.runtimeUnsupported',
  expert_avatar_unavailable: 'settings.experts.avatar.serverUnavailable',
  stale_goal: 'goal.errors.stale_goal',
  goal_mode_unavailable: 'goal.errors.goal_mode_unavailable',
  goal_exists: 'goal.errors.goal_exists',
  invalid_limits: 'goal.errors.invalid_limits',
  owner_changed: 'goal.errors.owner_changed',
  invalid_transition: 'goal.errors.invalid_transition',
  confirmation_required: 'goal.errors.confirmation_required',
  goal_not_found: 'goal.errors.goal_not_found',
  session_busy: 'goal.errors.session_busy',
  model_unavailable: 'errors.codes.model_unavailable',
  design_tool_unavailable: 'errors.codes.design_tool_unavailable',
  media_model_not_configured: 'errors.codes.media_model_not_configured',
  project_folder_invalid: 'projects.errors.project_folder_invalid',
  project_folder_exists: 'projects.errors.project_folder_exists',
  project_name_invalid: 'projects.errors.project_name_invalid',
  project_not_found: 'projects.notFound',
  project_folder_missing: 'errors.codes.project_folder_missing',
  workspace_missing: 'errors.codes.workspace_missing',
  invalid_cwd: 'errors.codes.invalid_cwd',
  // 引擎报错的原文由 runtime 在边界归一成这些码（engines/ohmyagent/errors.ts），原文认不出就原样透传
  engine_cancelled: 'errors.codes.engine_cancelled',
  engine_timeout: 'errors.codes.engine_timeout',
  // 引擎在自己的预算内没回复（runtime 的 engine_no_response）：界面只说"没响应"，引擎原文留在运行日志里
  engine_no_response: 'errors.timeout',
  engine_no_result: 'errors.codes.engine_no_result',
  engine_internal: 'errors.codes.engine_internal',
  session_missing: 'errors.codes.session_missing',
  context_overflow: 'errors.codes.context_overflow',
  upstream_unauthorized: 'errors.codes.upstream_unauthorized',
  upstream_rate_limited: 'errors.codes.upstream_rate_limited',
  upstream_unavailable: 'errors.codes.upstream_unavailable',
  upstream_rejected: 'errors.codes.upstream_rejected',
  tool_name_rejected: 'errors.codes.tool_name_rejected',
  // 画布写保护：HTML 正文乐观并发冲突、缺失基线，以及收纳组成员数上限
  canvas_revision_conflict: 'errors.codes.canvas_revision_conflict',
  canvas_storyboard_history_conflict: 'canvasItem.storyboardConflict',
  design_state_revision_conflict: 'errors.codes.design_state_revision_conflict',
  canvas_html_content_conflict: 'errors.codes.canvas_html_content_conflict',
  invalid_canvas_html_expected_content: 'errors.codes.invalid_canvas_html_expected_content',
  canvas_group_full: 'errors.codes.canvas_group_full',
  // 画布收纳分组的结构性操作：成员忙碌或锁定、以及不合法的选中集合
  canvas_node_busy: 'errors.codes.canvas_node_busy',
  canvas_node_locked: 'errors.codes.canvas_node_locked',
  invalid_canvas_group_selection: 'errors.codes.invalid_canvas_group_selection',
  media_remove_background_not_isolated: 'errors.codes.media_remove_background_not_isolated',
  media_cutout_chroma_missing: 'errors.codes.media_remove_background_not_isolated',
  media_cutout_background_insufficient: 'errors.codes.media_remove_background_not_isolated',
  media_cutout_quality_failed: 'errors.codes.media_cutout_quality_failed',
}

const SKILL_ERROR_KEYS: Record<string, string> = {
  skill_import_no_skills: 'noImportableSkills',
  skill_import_invalid_manifest: 'invalidImportManifest',
  skill_import_multiple_manifests: 'multipleImportManifests',
  skill_import_invalid_name: 'invalidImportName',
  skill_import_missing_description: 'missingImportDescription',
  skill_manifest_missing: 'missingManifest',
  skill_manifest_encoding: 'invalidManifestEncoding',
  skill_manifest_bom: 'manifestBOM',
  skill_manifest_frontmatter_missing: 'missingFrontmatter',
  skill_manifest_frontmatter_unclosed: 'unclosedFrontmatter',
  skill_manifest_yaml_invalid: 'invalidManifestYAML',
  skill_content_too_large: 'manifestTooLarge',
  skill_upload_too_large: 'uploadTooLarge',
  skill_package_rejected: 'importRejected',
  skill_package_too_many_entries: 'tooManyEntries',
  skill_package_truncated: 'truncatedPackage',
  skill_package_corrupt: 'corruptPackage',
  'Skill ZIP has no SKILL.md': 'missingManifest',
  'Select a folder containing SKILL.md': 'missingManifest',
  'SKILL.md exceeds 512 KiB': 'manifestTooLarge',
  'Skill ZIP exceeds 20 MiB': 'packageTooLarge',
  'ZIP exceeds compressed size limit': 'packageTooLarge',
  'ZIP contents exceed the size limit': 'expandedTooLarge',
  'Too many files in ZIP': 'tooManyFiles',
  'Encrypted ZIP packages are not supported': 'encryptedPackage',
  'Skill packages cannot include symbolic links': 'packageSymlink',
  'Skill packages can only include regular files': 'packageSpecialFile',
  'Skill packages cannot include unsafe paths': 'unsafePackagePaths',
  'Skill packages cannot include duplicate paths': 'duplicatePackagePaths',
  'ZIP contains conflicting file and parent paths': 'conflictingPackagePaths',
  'Skill packages cannot include non-empty directories': 'invalidPackageDirectory',
  'ZIP paths cannot exceed 4096 bytes': 'packagePathTooLong',
  'ZIP paths cannot exceed 128 components': 'packagePathTooDeep',
  'zip: not a valid zip file': 'invalidPackageZIP',
  'not a zip file': 'invalidPackageZIP',
  'zip: checksum error': 'corruptPackage',
  'zip: unsupported compression algorithm': 'unsupportedPackageCompression',
}

function skillErrorMessage(message: string, t: (key: string, options?: Record<string, unknown>) => string): string | undefined {
  if (message === 'skill_instructions_required') return t('settings.resources.fieldRequired', { field: t('settings.skills.content') })
  const rejected = message.match(/^skill_package_rejected:\s*(.+)$/s)
  if (rejected) return t('settings.skills.importRejectedReason', { reason: rejected[1] })
  const outside = message.match(/^skill_package_outside_root:\s*(.+)$/s)
  if (outside) return t('settings.skills.outsidePackageRoot', { path: outside[1] })
  if (/^unsupported zip method \d+ for /.test(message)) return t('settings.skills.unsupportedPackageCompression')
  if (message === 'Skill packages allow at most 5000 files and 50 MiB of contents') return t('settings.skills.folderTooLarge')
  const key = SKILL_ERROR_KEYS[message]
  return key ? t('settings.skills.' + key) : undefined
}

type TranslateError = (key: string, options?: Record<string, unknown>) => string
type ConnectorNames = readonly { id: string; name: string }[]

export function expertConnectorFailure(message: string, t: TranslateError, connectors?: ConnectorNames) {
  const match = /^required connector provider "([^"\r\n]+)" has no (connected instance|supplied server)$/.exec(message)
  if (!match) return undefined
  const missing = match[2] === 'supplied server'
  if (match[1] === KNOWLEDGE_BASE_CONNECTOR_ID) return {
    message: t(missing ? 'settings.experts.missingKnowledgeBase' : 'settings.experts.offlineKnowledgeBase'),
    section: 'knowledgeBases' as const,
    action: t('settings.knowledgeBases.manage'),
  }
  const name = connectors?.find(connector => connector.id === match[1])?.name?.trim()
  if (!name) return {
    message: t(missing ? 'settings.experts.missingUnknownConnector' : 'settings.experts.offlineUnknownConnector'),
    section: 'experts' as const,
    action: t('settings.experts.openSettings'),
  }
  return {
    message: t(missing ? 'settings.experts.missingConnector' : 'settings.experts.offlineConnector', { name }),
    section: 'tools' as const,
    action: t('capabilities.tools.openSettings'),
  }
}

export function sessionErrorSummary(reason: string, t: TranslateError): string {
  const retry = /^provider retry limit reached after \d+ retries:\s*/i.exec(reason)
  if (retry) {
    const cause = reason.slice(retry[0].length).trim()
    const reset = /^(?:Post|Get) "[^"\r\n]+": (?:read|write) tcp [^\r\n]+: (?:connection reset by peer|(?:wsarecv|wsasend): An existing connection was forcibly closed by the remote host\.?)$/i.test(cause)
    return t(reset ? 'errors.modelConnectionReset' : 'errors.modelRetriesExhausted')
  }
  return friendlyError(reason, t)
}

const loginReasons = new Set([
  'network_error', 'oauth_discovery_failed', 'access_denied', 'user_mismatch', 'login_failed',
  ErrorCode.runtimeUnavailable, ErrorCode.runtimeExited, 'runtime_killed', 'invalid_user', 'invalid_authorize_url',
])

export function friendlyError(error: unknown, t: TranslateError, connectors?: ConnectorNames): string {
  if (error instanceof MediaExportError) return t(error.key, error.values)
  const imageFailure = imageCapabilityFailure(error) ?? imageCapabilityFailure((error as { data?: { imageFailure?: unknown } } | null)?.data?.imageFailure)
  if (imageFailure) return t(imageFailure.error === ErrorCode.imageVectorizationUnavailable ? 'imageProcessing.vectorization' : 'imageProcessing.' + imageFailure.reason)
  // 跨 IPC 与前端异常共用原因码映射；旧运行时的固定错误文本保留兼容入口。
  const message = errorMessage(error)
  if (message === 'member_resource_denied') return t('settings.resources.sharing.policyDenied')
  if (message === 'canvas_extract_copy_webm' || message === 'canvas_extract_copy_mp4') {
    return t('videoEdit.extraction.copy', { format: message === 'canvas_extract_copy_webm' ? 'WebM' : 'MP4' })
  }
  if (message === 'production_confirmation_ambiguous') return t('whiteboard.review.ambiguous', { action: t('question.skip') })
  if (message === 'production_answer_save_failed' && error instanceof Error) {
    return t('whiteboard.review.saveFailed', { reason: friendlyError(errorMessage(error.cause), t, connectors) })
  }
  if (message.startsWith(LOGIN_FAILURE_PREFIX)) {
    const reason = message.slice(LOGIN_FAILURE_PREFIX.length)
    return loginReasons.has(reason) ? t('login.failures.' + reason) : t('login.failures.unknown', { reason })
  }
  const connector = expertConnectorFailure(message, t, connectors)
  if (connector) return connector.message
  if (/^expert_unavailable(?::\s*\S+)?$/.test(message)) return t('settings.experts.selectionUnavailable')
  // 专家包在原因码外补充固定的依赖上下文；只识别合法技能名，并复用技能校验文案。
  const dependency = message.match(/^技能 "([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})" 预检失败: (.+)$/s)
  if (dependency) {
    const reason = skillErrorMessage(dependency[2], t)
    if (reason) return t('settings.skills.dependencyInvalid', { name: dependency[1], reason })
  }
  const selected = /^所选(模板|设计风格|设计系统)「([^\r\n]+)」准备失败，请重试或重新选择：(design_forbidden|design_unauthorized)$/.exec(message)
  if (selected) {
    const kind = selected[1] === '模板' ? 'template' : selected[1] === '设计风格' ? 'style' : 'designSystem'
    return t('design.selectedResourceFailed', { kind: t('design.' + kind), id: selected[2], reason: t(REASON_KEYS[selected[3]]!) })
  }
  const skillMessage = skillErrorMessage(message, t)
  if (skillMessage) return skillMessage
  const goalStop = message.match(/^(usage_unknown|provider_usage_limit|token_budget|auto_turn_budget|active_time_budget|user_paused|resume_confirmation|interrupted_unknown|handoff_recovery_confirmation):/)
  if (goalStop) return t('goal.stopReasons.' + goalStop[1])
  if (/^stale_goal:/.test(message)) return t('goal.errors.stale_goal')
  const code = errorCode(error) ?? errorCode(message)
  const key = code && CODE_KEYS[code]
  if (key) return t(key)
  if (REASON_KEYS[message]) return t(REASON_KEYS[message])
  if (/^GET https?:\/\/[^/?#\s]+(?:\/[^?#\s]*)?\/api\/v1\/kb\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}: HTTP 403$/i.test(message)) return t('settings.knowledgeBases.selectionDenied')
  if (/^skill_(?:not_found|unavailable|download_failed|checksum_mismatch|version_changed)(?::|$)/.test(message)) return t('capabilities.issues.skillUnavailable')
  const unsupported = message.match(/thinking effort "([^"]+)" is not supported by this model \(supported: ([^)]*)\)/)
  if (unsupported) {
    const label = (value: string) => /^(minimal|low|medium|high|xhigh|max)$/.test(value) ? t('session.thinkingShort.' + value) : value
    const levels = unsupported[2].split(',').map(value => value.trim()).filter(Boolean)
    const supported = levels.length ? levels.map(label).join(t('errors.listSeparator')) : t('settings.common.none')
    return t('errors.unsupportedThinking', { effort: label(unsupported[1]), supported })
  }
  if (['session_running', 'Session is busy; cannot change thinking while running'].includes(message)) return t('errors.sessionRunning')
  // 这条输入到的时候本轮已经收尾（引擎回"没在运行"）：运行时已把它排到队首并作为新一轮发出，别让用户以为丢了
  if (['Session is not running', 'Session is no longer accepting steer messages'].includes(message)) return t('errors.turnEnded')
  if (/^(Internal error|Unknown error)$/i.test(message)) return t('errors.unknown')
  return message
}
