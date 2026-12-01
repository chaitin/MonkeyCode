/**
 * [INPUT]: 依赖跨进程错误的字符串和结构化 code 字段。
 * [OUTPUT]: 提供 ErrorCode、CodedError 和错误识别函数，含网页批注的页面遮挡、目标失效、保存忙碌及操作失败、证书校验失败、PPTX 保存快照失效与运行时安装包下载错误。
 * [POS]: 宿主、界面与运行时共享的错误语义；界面按代码选择文案。
 * 桌面安全存储的原因码区分系统凭据存储、Linux 密钥环和 WSL 会话。
 * 桌面更新源无效时仅返回原因码，界面按当前语言解释地址要求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 跨进程边界的错误码，只有一处定义。
// main → renderer 经 Electron IPC 只能传 message，所以约定：抛出的 Error 以错误码作为 message，
// 另一端用 errorCode() 取回再决定文案；不要在任何一端用正则匹配人类可读的文案。
// 前端自己产生的错误（请求超时、通道关闭）也用这里的码，方便统一映射到 i18n。

export const ErrorCode = {
  annotationInvalid: 'annotation_invalid',
  annotationInvalidImage: 'annotation_invalid_image',
  annotationUseRegion: 'annotation_use_region',
  annotationPageObscured: 'annotation_page_obscured',
  annotationTargetGone: 'annotation_target_gone',
  annotationSavingBusy: 'annotation_saving_busy',
  annotationPageOperationFailed: 'annotation_page_operation_failed',
  annotationPageUnavailable: 'annotation_page_unavailable',
  annotationCaptureChanged: 'annotation_capture_changed',
  annotationCaptureTooLarge: 'annotation_capture_too_large',
  annotationStorageFull: 'annotation_storage_full',
  imageProcessingUnavailable: 'image_processing_unavailable',
  imageVectorizationUnavailable: 'image_vectorization_unavailable',
  // 运行时监督（main → renderer）
  runtimeFailed: 'runtime_failed', // 连续崩溃后熔断中，稍后自动恢复
  runtimeExited: 'runtime_exited', // 等待就绪期间运行时退出
  runtimeStopped: 'runtime_stopped', // 计划内停止：账号切换或退出
  runtimeNotReady: 'runtime_not_ready', // 就绪超时
  runtimeUnavailable: 'runtime_unavailable', // 连接建立时运行时已不在
  runtimeDownloadFailed: 'runtime_download_failed', // 安装包下载没有成功响应
  runtimeDownloadInvalid: 'runtime_download_invalid', // 大小或摘要与已签名清单不一致，拒绝保存
  runtimeReleaseChanged: 'runtime_release_changed', // 用户确认的版本或摘要已经不是当前发行
  noActiveAccount: 'no_active_account',
  invalidRequest: 'invalid_request',
  invalidSender: 'invalid_sender',
  invalidDeviceTarget: 'invalid_device_target',
  invalidDeviceAlias: 'invalid_device_alias',
  invalidDeviceFileRef: 'invalid_device_file_ref',
  invalidFileLink: 'invalid_file_link',
  fileGrantExpired: 'file_grant_expired',
  fileAccessDenied: 'file_access_denied',
  fileUnavailable: 'file_unavailable',
  fileReadFailed: 'file_read_failed',
  fileReadTimeout: 'file_read_timeout',
  fileChanged: 'file_changed',
  fileDownloadFailed: 'file_download_failed',
  fileDownloadMissing: 'file_download_missing',
  fileTransferBusy: 'file_transfer_busy',
  remoteFilesUnavailable: 'remote_files_unavailable',
  directoriesUnavailable: 'directories_unavailable',
  invalidDirectoryResponse: 'invalid_directory_response',
  directoryPathInvalid: 'directory_path_invalid',
  directoryUnavailable: 'directory_unavailable',
  directoryChanged: 'directory_changed',
  directoryBusy: 'directory_busy',
  directoryTimeout: 'directory_timeout',
  directoryNameInvalid: 'directory_name_invalid',
  directoryExists: 'directory_exists',
  directoryPermissionDenied: 'directory_permission_denied',
  directoryCreateFailed: 'directory_create_failed',
  sessionReadsUnavailable: 'session_reads_unavailable',
  sessionReadFailed: 'session_read_failed',
  sessionReadTooLarge: 'session_read_too_large',
  sessionReadBusy: 'session_read_busy',
  historySyncOverflow: 'history_sync_overflow',
  defaultResourceChangesUnavailable: 'default_resource_changes_unavailable',
  configReadsUnavailable: 'config_reads_unavailable',
  configReadFailed: 'config_read_failed',
  configReadTooLarge: 'config_read_too_large',
  configReadBusy: 'config_read_busy',
  invalidDeviceTicket: 'invalid_device_ticket',
  deviceOffline: 'device_offline',
  remoteAccessUnsupported: 'remote_access_unsupported',
  remoteAccessUnavailable: 'remote_access_unavailable',
  remoteHostUnsupported: 'remote_host_unsupported',
  deviceTargetChanged: 'device_target_changed',
  deviceStorageUnavailable: 'device_storage_unavailable',
  invalidTunnelMessage: 'invalid_tunnel_message',
  idempotencyConflict: 'idempotency_conflict',
  outcomeUnknown: 'outcome_unknown',
  operationsUnavailable: 'operations_unavailable',
  operationsBusy: 'operations_busy',
  unsupportedOperation: 'unsupported_operation',
  remoteUploadRequired: 'remote_upload_required',
  invalidUploadResponse: 'invalid_upload_response',
  invalidUploadRequest: 'invalid_upload_request',
  uploadsUnavailable: 'uploads_unavailable',
  uploadBusy: 'upload_busy',
  uploadTooLarge: 'upload_too_large',
  uploadSourceUnavailable: 'upload_source_unavailable',
  uploadSourceChanged: 'upload_source_changed',
  uploadSourceQuota: 'upload_source_quota_exceeded',
  uploadOffsetMismatch: 'upload_offset_mismatch',
  uploadTransferFailed: 'upload_transfer_failed',
  uploadStorageUnavailable: 'upload_storage_unavailable',
  operationStorageUnavailable: 'operation_storage_unavailable',
  remoteRequestTooLarge: 'remote_request_too_large',
  configurationConflict: 'configuration_conflict',
  configurationVersionRequired: 'configuration_version_required',
  operationPending: 'operation_pending',
  invalidOperationResponse: 'invalid_operation_response',
  recoveryDraftExists: 'recovery_draft_exists',
  interactionAlreadyResolved: 'already_resolved',
  interactionNotFound: 'interaction_not_found',
  interactionReadsUnavailable: 'interaction_reads_unavailable',
  interactionReadFailed: 'interaction_read_failed',
  interactionReadTooLarge: 'interaction_read_too_large',
  interactionReadBusy: 'interaction_read_busy',
  interactionAnswerTooLarge: 'interaction_answer_too_large',
  resourceWritesUnavailable: 'resource_writes_unavailable',
  resourceWritesBusy: 'resource_writes_busy',
  resourceWriteTooLarge: 'resource_write_too_large',
  missingExecutionId: 'missing_execution_id',
  cancelExecutionUnsupported: 'cancel_execution_unsupported',
  invalidCancelTarget: 'invalid_cancel_target',

  // 账号与登录
  loginCancelled: 'login_cancelled',
  loginBrowserPickerFailed: 'login_browser_picker_failed',
  loginTimeout: 'login_timeout',
  certificateUntrusted: 'certificate_untrusted',
  unknownAccount: 'unknown_account',
  invalidAccountId: 'invalid_account_id',
  invalidServer: 'invalid_server',
  accountSignedOut: 'account_signed_out',
  accountIdConflict: 'account_id_conflict', // 同一账号 ID 已属于另一个用户
  profileUnavailable: 'profile_unavailable',
  secureStorageUnavailable: 'secure_storage_unavailable',
  linuxSecureStorageUnavailable: 'linux_secure_storage_unavailable',
  wslSecureStorageUnavailable: 'wsl_secure_storage_unavailable',
  credentialsLocked: 'credentials_locked', // 系统密钥库不可用或数据密钥不匹配
  credentialsUnreadable: 'credentials_unreadable', // 本机凭据文件损坏

  // 更新
  updateNotAvailable: 'update_not_available',
  invalidUpdateSource: 'invalid_update_source',
  updateNotReady: 'update_not_ready',
  updateInProgress: 'update_in_progress', // 更新正在安装、即将退出：这时不能再排定数据位置迁移
  updateSessionEnding: 'update_session_ending', // Windows 会话正在结束（关机、注销）：这次不启动安装器，过一阵还在运行就能再装
  invalidUpdatePreference: 'invalid_update_preference',
  invalidUpdateVersion: 'invalid_update_version',

  // 偏好、外链、附件、日志
  invalidPrefs: 'invalid_prefs',
  invalidHotkeys: 'invalid_hotkeys', // renderer 报上来的全局快捷键清单写法不对
  invalidUrl: 'invalid_url',
  invalidDesignOrigins: 'invalid_design_origins',
  invalidPath: 'invalid_path',
  logsOpenFailed: 'logs_open_failed',
  attachmentNotLocal: 'attachment_not_local',
  attachmentUnavailable: 'attachment_unavailable', // 宿主在码后面附加 ": 文件名"
  attachmentNotFile: 'attachment_not_file', // 同上
  attachmentInvalidPaths: 'attachment_invalid_paths',
  attachmentInvalidPaste: 'attachment_invalid_paste',
  attachmentPasteFailed: 'attachment_paste_failed',
  attachmentHostOutdated: 'attachment_host_outdated', // 前端判断宿主 preload 缺少附件方法
  desktopEntryUnavailable: 'desktop_entry_unavailable', // 当前运行方式不需要用户级菜单入口（非 Linux + Wayland + AppImage）
  captureFailed: 'capture_failed', // 反馈截图：窗口画面为空，或压成 JPEG 后仍超过单张上限
  invalidEditCommand: 'invalid_edit_command', // 右键菜单请求的编辑命令不在白名单里
  resourceRevisionConflict: 'resource_revision_conflict', // 前端：资源在编辑期间被修改

  // 数据存储位置（docs/DATA-LOCATION-PLAN.md）
  dataLocationLocked: 'data_location_locked', // MONKEYAI_USER_DATA 指定了数据目录，不能在设置里更改
  dataLocationUnchanged: 'data_location_unchanged', // 所选位置就是当前数据目录
  dataLocationNested: 'data_location_nested', // 新旧位置互相包含
  dataLocationNotEmpty: 'data_location_not_empty', // 目标已存在且有其他文件，不合并
  dataLocationNotWritable: 'data_location_not_writable',
  dataLocationNoSpace: 'data_location_no_space',
  dataLocationNetwork: 'data_location_network', // 网络路径上 SQLite 与文件锁不可靠
  dataLocationReserved: 'data_location_reserved', // 安装目录、应用包、系统临时目录，或会把位置记录、恢复用的临时目录包进来的位置
  dataLocationExpired: 'data_location_expired', // 确认时找不到对应的选择，需要重新选择
  dataLocationUnavailable: 'data_location_unavailable', // 迁移目标在重启后不可用
  dataLocationCopyFailed: 'data_location_copy_failed',
  dataLocationVerifyFailed: 'data_location_verify_failed', // 复制后核对文件数或大小不一致
  dataLocationCancelled: 'data_location_cancelled',
  dataLocationNotData: 'data_location_not_data', // 指回已有数据时，所选文件夹不是 MonkeyAI 数据目录
  dataLocationBusy: 'data_location_busy', // 所选位置的旧数据正在删除或删到一半，不能切过去，也不能往里复制
  dataLocationUnsupported: 'data_location_unsupported', // 目标文件系统建不了符号链接（Linux 上的 FAT32 / exFAT），Chromium 单实例锁会失败
  dataLocationRecord: 'data_location_record', // 位置记录读不出来或写不进去，不能更改位置
  dataLocationInUse: 'data_location_in_use', // 上一个实例迟迟没有退出，源数据还在被使用
  dataMigrationPending: 'data_migration_pending', // 数据位置迁移已排定、正在重启：这次不安装更新，迁移完成后再装

  // 工作区能力：浏览器、HTML 预览、终端
  workspaceHostUnavailable: 'workspace_host_unavailable',
  invalidWorkspace: 'invalid_workspace',
  invalidWorkspaceScope: 'invalid_workspace_scope',
  browserUnavailable: 'browser_unavailable',
  invalidBrowserAction: 'invalid_browser_action',
  invalidBrowserBounds: 'invalid_browser_bounds',
  invalidBrowserUrl: 'invalid_browser_url',
  chromeImportUnavailable: 'chrome_import_unavailable', // 读取 Chrome 登录状态用的随包解密程序缺失、超时或解不开密钥
  htmlPreviewUnavailable: 'html_preview_unavailable',
  invalidHtmlPreview: 'invalid_html_preview',
  previewHttpUnavailable: 'preview_http_unavailable',
  invalidPreviewBounds: 'invalid_preview_bounds',
  officePreviewUnavailable: 'office_preview_unavailable',
  previewTooLarge: 'preview_too_large',
  editableExportEngineUnavailable: 'editable_export_engine_unavailable',
  pptxValidationStale: 'pptx_validation_stale', // 保存前 PPTX 字节与已校验摘要不一致
  terminalNotFound: 'terminal_not_found',
  terminalExited: 'terminal_exited',
  terminalUnavailable: 'terminal_unavailable',
  terminalConflict: 'terminal_conflict',
  terminalStaleInstance: 'terminal_stale_instance',
  terminalControlChanged: 'terminal_control_changed',
  terminalHistoryLost: 'terminal_history_lost',
  terminalLimitReached: 'terminal_limit_reached',
  terminalProtocolFailed: 'terminal_protocol_failed',
  terminalCleanupFailed: 'terminal_cleanup_failed',
  invalidTerminalInput: 'invalid_terminal_input',
  invalidTerminalSize: 'invalid_terminal_size',
  invalidTerminalSequence: 'invalid_terminal_sequence',
  invalidTerminalAttachment: 'invalid_terminal_attachment',

  // 前端本地
  acpTimeout: 'acp_timeout',
  acpClosed: 'acp_closed',
} as const

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 登录子进程的失败原因跨越 Electron IPC 后仍保留登录上下文。 */
export const LOGIN_FAILURE_PREFIX = 'login_failed: '

const CODES = new Set<string>(Object.values(ErrorCode))

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && CODES.has(value)
}

/**
 * 从任意错误里取出已知错误码。接受：错误码字符串本身、带 code 属性的错误、
 * message 就是错误码的错误，以及 Electron IPC 包装后的 "Error invoking remote method 'x': Error: code"。
 * 取不到返回 null，调用方再退回到展示原始文案。
 */
export function errorCode(error: unknown): ErrorCode | null {
  if (typeof error === 'string') return isErrorCode(error) ? error : null
  if (!error || typeof error !== 'object') return null
  const code = (error as { code?: unknown }).code
  if (isErrorCode(code)) return code
  const message = (error as { message?: unknown }).message
  if (typeof message !== 'string') return null
  // 从后往前找第一段是错误码的：IPC 包装把码放在最后；"attachment_unavailable: 文件名" 这类把码放在最前
  const segments = message.split(':').map((part) => part.trim()).reverse()
  return segments.find(isErrorCode) ?? null
}

/** 带码的错误：message 就是错误码，跨 IPC 后仍能被 errorCode() 认出 */
export class CodedError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause })
    this.name = 'CodedError'
    this.code = code
  }
}
