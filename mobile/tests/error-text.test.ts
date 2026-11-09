/**
 * [INPUT]: 依赖 src/lib/error-text 的码表。
 * [OUTPUT]: 验证码表覆盖调研文档列出的错误码，且文案与可重试判定稳定。
 * [POS]: 错误提示的回归；页面文案直接来自这张表，改了这里会影响所有页面。
 * [PROTOCOL]: 码表来源见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §10。
 */

import {
  describeErrorCode,
  errorTextOf,
  isRetryable,
  knownErrorCodes,
} from '../src/lib/error-text';

/** 调研文档 §10 里与手机端相关的码，必须全部有中文文案。 */
const REQUIRED = [
  'invalid_device_target',
  'invalid_device_ticket',
  'device_offline',
  'device_revoked',
  'device_target_changed',
  'remote_access_unsupported',
  'remote_access_unavailable',
  'remote_upload_required',
  'remote_request_too_large',
  'file_grant_expired',
  'file_access_denied',
  'file_unavailable',
  'session_reads_unavailable',
  'session_read_failed',
  'session_read_too_large',
  'session_read_busy',
  'uploads_unavailable',
  'upload_busy',
  'upload_too_large',
  'upload_offset_mismatch',
  'upload_transfer_failed',
  'already_resolved',
  'interaction_not_found',
  'missing_execution_id',
  'invalid_cancel_target',
  'configuration_conflict',
  'configuration_version_required',
  'login_cancelled',
  'login_timeout',
  'account_signed_out',
  'credentials_unreadable',
  'acp_timeout',
  'permission_denied',
  'authorization_state_unavailable',
  'connection_expired',
  'device_connection_limit',
  'upgrade_required',
];

describe('错误码文案', () => {
  it('调研文档列出的码全部有中文文案', () => {
    const known = new Set(knownErrorCodes());
    for (const code of REQUIRED) {
      expect(known.has(code)).toBe(true);
    }
  });

  it('已知码的文案不含英文码本身', () => {
    for (const code of REQUIRED) {
      const text = describeErrorCode(code);
      expect(text.message).not.toContain(code);
      expect(text.message).toMatch(/[\u4e00-\u9fa5]/);
    }
  });

  it('未知码保留原码，便于报障', () => {
    const text = describeErrorCode('some_new_code');
    expect(text.message).toContain('some_new_code');
    expect(text.retryable).toBe(true);
  });

  it('空码给出兜底文案', () => {
    expect(describeErrorCode(null).message).toBe('出了点问题');
    expect(describeErrorCode(undefined, '加载失败').message).toBe('加载失败');
  });

  it('可重试判定符合语义', () => {
    expect(isRetryable('device_offline')).toBe(true);
    expect(isRetryable('network_error')).toBe(true);
    expect(isRetryable('permission_denied')).toBe(false);
    expect(isRetryable('upgrade_required')).toBe(false);
    expect(isRetryable('already_resolved')).toBe(false);
  });

  it('有 hint 时拼成两句话', () => {
    expect(errorTextOf('device_offline')).toContain('设备已离线');
    expect(errorTextOf('device_offline')).toContain('确认电脑开着');
    expect(errorTextOf('login_cancelled')).toBe('已取消登录');
  });
});
