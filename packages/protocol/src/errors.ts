// 跨进程边界的错误码，只有一处定义。
// main → renderer 经 Electron IPC 只能传 message，所以约定：抛出的 Error 以错误码作为 message，
// 另一端用 errorCode() 取回再决定文案；不要在任何一端用正则匹配人类可读的文案。
// 前端自己产生的错误（请求超时、通道关闭）也用这里的码，方便统一映射到 i18n。

export const ErrorCode = {
  // 运行时监督（main → renderer）
  runtimeFailed: 'runtime_failed', // 连续崩溃后熔断中，稍后自动恢复
  runtimeExited: 'runtime_exited', // 等待就绪期间运行时退出
  runtimeStopped: 'runtime_stopped', // 计划内停止：账号切换或退出
  runtimeNotReady: 'runtime_not_ready', // 就绪超时
  runtimeUnavailable: 'runtime_unavailable', // 连接建立时运行时已不在
  noActiveAccount: 'no_active_account',
  invalidRequest: 'invalid_request',
  invalidSender: 'invalid_sender',

  // 账号与登录
  loginCancelled: 'login_cancelled',
  loginTimeout: 'login_timeout',
  unknownAccount: 'unknown_account',
  invalidAccountId: 'invalid_account_id',
  invalidServer: 'invalid_server',
  accountSignedOut: 'account_signed_out',
  accountIdConflict: 'account_id_conflict', // 同一账号 ID 已属于另一个用户
  profileUnavailable: 'profile_unavailable',
  credentialsLocked: 'credentials_locked', // 系统密钥库不可用或数据密钥不匹配
  credentialsUnreadable: 'credentials_unreadable', // 本机凭据文件损坏

  // 更新
  updateNotAvailable: 'update_not_available',
  updateNotReady: 'update_not_ready',
  invalidUpdatePreference: 'invalid_update_preference',
  invalidUpdateVersion: 'invalid_update_version',

  // 偏好、外链、附件、日志
  invalidPrefs: 'invalid_prefs',
  invalidHotkeys: 'invalid_hotkeys', // renderer 报上来的全局快捷键清单写法不对
  invalidUrl: 'invalid_url',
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
  terminalNotFound: 'terminal_not_found',
  terminalExited: 'terminal_exited',
  invalidTerminalInput: 'invalid_terminal_input',
  invalidTerminalSize: 'invalid_terminal_size',
  invalidTerminalSequence: 'invalid_terminal_sequence',
  invalidTerminalAttachment: 'invalid_terminal_attachment',

  // 前端本地
  acpTimeout: 'acp_timeout',
  acpClosed: 'acp_closed',
} as const

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]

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
