/**
 * [INPUT]: 依赖 i18n 的 errors 命名空间与简中码表键。
 * [OUTPUT]: 把控制面与 ACP 的错误码取成当前语言的提示，以及「是否可重试」的判定。
 * [POS]: 界面上所有错误文案的唯一来源；页面不再各自写一套 if-else 映射。
 * [PROTOCOL]: 码表来自 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §10。
 *             文案在 locales/*.ts 的 errors 里，这里只保留「哪些码可重试」。
 *             新增文案时若忘了加这里，该码会被当成未知码——测试会拦住。
 */

import { t } from '../i18n';
import { zhCN } from '../i18n/locales/zh-CN';

export interface ErrorText {
  /** 给用户看的一句话 */
  message: string;
  /** 补充一句「怎么办」；没有建议时为 undefined */
  hint?: string;
  /** 重试是合理的（网络、超时、设备临时离线） */
  retryable: boolean;
}

/**
 * 可重试的码。
 *
 * 只保留这一个判定表：文案已搬进 i18n，重试语义与语言无关。
 * 不在这里列出的码一律不重试——重试一个必然失败的请求只会浪费用户时间。
 */
const RETRYABLE: Record<string, true> = {
  network_error: true,
  request_timeout: true,
  acp_timeout: true,
  login_cancelled: true,
  login_timeout: true,
  device_offline: true,
  connection_expired: true,
  invalid_device_ticket: true,
  invalid_device_directory: true,
  duplicate_machine_id: true,
  directory_changed: true,
  remote_access_unavailable: true,
  device_target_changed: true,
  authorization_state_unavailable: true,
  access_limit_reached: true,
  session_reads_unavailable: true,
  session_read_failed: true,
  session_read_busy: true,
  configuration_conflict: true,
  missing_execution_id: true,
  engine_cancelled: true,
  engine_timeout: true,
  engine_no_result: true,
  engine_internal: true,
  engine_no_response: true,
  session_running: true,
  upstream_rate_limited: true,
  upstream_unavailable: true,
  reporting_turn_pending: true,
  invalid_cancel_target: true,
  interaction_not_found: true,
  outbound_queue_full: true,
  write_timeout: true,
  file_grant_expired: true,
  invalid_file_grant: true,
  uploads_unavailable: true,
  upload_busy: true,
  upload_offset_mismatch: true,
  upload_transfer_failed: true,
  upload_source_unavailable: true,
  upload_source_changed: true,
  upload_storage_unavailable: true,
  upload_not_found: true,
  upload_expired: true,
  invalid_upload_response: true,
};

/**
 * 已知错误码。
 *
 * 取自简中 errors 的键：只要写进字典就算认识，与是否可重试无关。
 * 直接读数据模块而不是维护第二份名单，避免码表与文案走岔。
 */
const KNOWN: Record<string, true> = Object.fromEntries(
  Object.keys(zhCN.errors).map(code => [code, true as const]),
);

function messageOf(code: string): string {
  return t(`errors.${code}.message`);
}

function hintOf(code: string): string | undefined {
  const key = `errors.${code}.hint`;
  const hint = t(key);
  // 缺键时 t() 返回键名本身，据此判断这条码有没有「怎么办」
  return hint === key ? undefined : hint;
}

/**
 * 查错误文案。
 *
 * 未知码不丢信息：message 带上原始码，用户报障时能直接念出来。
 */
export function describeErrorCode(
  code: string | null | undefined,
  fallback?: string,
): ErrorText {
  const base = fallback ?? t('errors.fallback');
  if (!code) return { message: base, retryable: true };
  if (!KNOWN[code]) {
    return {
      message: t('errors.fallbackWithCode', { fallback: base, code }),
      hint: t('errors.unknownHint'),
      retryable: true,
    };
  }
  return {
    message: messageOf(code),
    hint: hintOf(code),
    retryable: Boolean(RETRYABLE[code]),
  };
}

/** 只要一句话时用这个。语序与标点由 errors.join 决定，不能写死中文句号。 */
export function errorTextOf(
  code: string | null | undefined,
  fallback?: string,
): string {
  const described = describeErrorCode(code, fallback);
  return described.hint
    ? t('errors.join', { message: described.message, hint: described.hint })
    : described.message;
}

/** 重试是否有意义。 */
export function isRetryable(code: string | null | undefined): boolean {
  return describeErrorCode(code).retryable;
}

/** 码表里已有的全部错误码；测试与文档用。 */
export function knownErrorCodes(): string[] {
  return Object.keys(KNOWN).sort();
}
