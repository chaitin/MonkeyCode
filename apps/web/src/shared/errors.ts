import { ErrorCode, errorCode } from '@monkeyai/protocol'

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

/** A turn failure already emitted a session notification, but must still restore the draft. */
export class ReportedError extends Error {
  readonly reported = true
}

export function isReportedError(error: unknown): boolean {
  return error instanceof ReportedError
}

/** 用户可能看到的错误码及其文案键；不在表里的码退回原始文案展示 */
const CODE_KEYS: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.acpTimeout]: 'errors.timeout',
  [ErrorCode.runtimeFailed]: 'errors.runtimeFailed',
  [ErrorCode.runtimeNotReady]: 'errors.codes.runtime_not_ready',
  [ErrorCode.runtimeExited]: 'errors.codes.runtime_exited',
  [ErrorCode.runtimeStopped]: 'errors.codes.runtime_stopped',
  [ErrorCode.noActiveAccount]: 'errors.codes.no_active_account',
  [ErrorCode.loginTimeout]: 'errors.codes.login_timeout',
  [ErrorCode.unknownAccount]: 'errors.codes.unknown_account',
  [ErrorCode.credentialsLocked]: 'errors.codes.credentials_locked',
  [ErrorCode.credentialsUnreadable]: 'errors.codes.credentials_unreadable',
  [ErrorCode.updateNotAvailable]: 'errors.codes.update_not_available',
  [ErrorCode.updateNotReady]: 'errors.codes.update_not_ready',
  [ErrorCode.workspaceHostUnavailable]: 'errors.codes.workspace_host_unavailable',
  [ErrorCode.browserUnavailable]: 'errors.codes.browser_unavailable',
  [ErrorCode.chromeImportUnavailable]: 'errors.codes.chrome_import_unavailable',
  [ErrorCode.htmlPreviewUnavailable]: 'errors.codes.html_preview_unavailable',
  [ErrorCode.terminalExited]: 'errors.codes.terminal_exited',
  [ErrorCode.terminalNotFound]: 'errors.codes.terminal_not_found',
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

/** 运行时用 invalid_params 的 reason 报的原因码；信封里只有 "Invalid params"，不翻就只能给用户看原因码本身 */
const REASON_KEYS: Record<string, string> = {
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

export function friendlyError(error: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  // 跨 IPC 与前端自己的错误都以错误码为准，取到就翻译，不再匹配人类可读文案
  const code = errorCode(error)
  const key = code && CODE_KEYS[code]
  if (key) return t(key)
  const message = errorMessage(error)
  if (REASON_KEYS[message]) return t(REASON_KEYS[message])
  if (/^skill_(?:not_found|unavailable|download_failed|checksum_mismatch|version_changed)(?::|$)/.test(message)) return t('capabilities.issues.skillUnavailable')
  const unsupported = message.match(/thinking effort "([^"]+)" is not supported by this model \(supported: ([^)]+)\)/)
  if (unsupported) {
    const label = (value: string) => /^(minimal|low|medium|high|xhigh|max)$/.test(value) ? t('session.thinkingShort.' + value) : value
    return t('errors.unsupportedThinking', { effort: label(unsupported[1]), supported: unsupported[2].split(',').map(value => label(value.trim())).join(t('errors.listSeparator')) })
  }
  if (['session_running', 'Session is busy; cannot change thinking while running'].includes(message)) return t('errors.sessionRunning')
  // 这条输入到的时候本轮已经收尾（引擎回"没在运行"）：运行时已把它排到队首并作为新一轮发出，别让用户以为丢了
  if (['Session is not running', 'Session is no longer accepting steer messages'].includes(message)) return t('errors.turnEnded')
  if (/^(Internal error|Unknown error)$/i.test(message)) return t('errors.unknown')
  return message
}
