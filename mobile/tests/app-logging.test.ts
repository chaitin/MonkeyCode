/**
 * [INPUT]: 依赖 src/log 的 sink / redact / sampler 纯函数。
 * [OUTPUT]: 校验脱敏、采样与批量写入不会破坏业务。
 * [POS]: 运行日志的回归测试；不依赖原生模块。
 */

jest.mock('../src/log/native', () => ({
  appendLine: jest.fn(() => true),
  LAUNCH_ID: 'l-test',
  resolveLaunchId: () => 'l-test',
  appLogsSupported: () => true,
  listAppLogs: async () => [],
  shareAppLog: async () => undefined,
  currentLogFile: () => 'app-test.log',
}));

// 在 mock 之后再取，才能拿到同一个 jest.fn
const { appendLine } = require('../src/log/native') as { appendLine: jest.Mock };

import { flush, logEvent, resetAppLoggingForTests } from '../src/log/sink';
import { resetLogContextForTests } from '../src/log/context';
import { sanitize, hostOf, pathTemplate, errorFields, bytesBucket, shortId } from '../src/log/redact';
import { shouldKeep } from '../src/log/sampler';

beforeEach(() => {
  appendLine.mockClear();
  resetAppLoggingForTests();
  resetLogContextForTests();
});

test('敏感键与凭据字段不落盘', () => {
  const out = sanitize({
    token: 'abc',
    Authorization: 'Bearer x',
    code_verifier: 'v',
    ticket: 't',
    ok: 'keep',
    nested: { password: 'p', value: 1 },
  });
  expect(out).toEqual({ ok: 'keep', nested: '{"value":1}' });
});

test('用户目录与超长文本被归一', () => {
  const long = 'x'.repeat(500);
  const out = sanitize({ path: '/Users/alice/project/a.ts', note: long });
  expect(out.path).toBe('/Users/<user>/project/a.ts');
  expect(String(out.note).length).toBe(200);
});

test('URL 只保留 host，路径模板替换 id', () => {
  expect(hostOf('https://monkey.example.com/api/v1/x?token=1')).toBe('monkey.example.com');
  expect(hostOf('not a url')).toBeUndefined();
  expect(
    pathTemplate('https://h/api/v1/endpoints/3f7c1a9b-0000-1111-2222-333344445555/connections'),
  ).toBe('/api/v1/endpoints/{id}/connections');
});

test('错误只留 code/status/首帧，不留 message', () => {
  const error = Object.assign(new Error('用户消息不应出现'), {
    code: 'device_offline',
    status: 409,
    stack: 'Error: x\n    at run (/data/dev/a.ts:1:2)',
  });
  expect(errorFields(error)).toEqual({
    name: 'Error',
    code: 'device_offline',
    status: 409,
    at: 'at run (/data/dev/a.ts:1:2)',
  });
});

test('大小分桶与短 id', () => {
  expect(bytesBucket(1024)).toBe('<64KB');
  expect(bytesBucket(2 * 1024 * 1024)).toBe('1MB-10MB');
  expect(shortId('3f7c1a9b-ffff')).toBe('3f7c1a9b');
});

test('warn/error 与关键 info 不采样，低价值 info 采样', () => {
  expect(shouldKeep('task.create.fail', 'error', 'l', 1)).toBe(true);
  expect(shouldKeep('link.ws.close', 'warn', 'l', 1)).toBe(true);
  expect(shouldKeep('app.start', 'info', 'l', 1)).toBe(true);
  const kept = Array.from({ length: 500 }, (_, index) =>
    shouldKeep('boot.stage', 'info', 'l-test', index),
  ).filter(Boolean).length;
  expect(kept).toBeGreaterThan(50);
  expect(kept).toBeLessThan(160);
});

test('error 立即写入，info 批量后写入', () => {
  logEvent('task.create.fail', 'error', { scope: 'sessions', stage: 'connect' });
  expect(appendLine).toHaveBeenCalledTimes(1);
  const payload = String(appendLine.mock.calls[0][0]);
  const record = JSON.parse(payload.trim());
  expect(record.event).toBe('task.create.fail');
  expect(record.launch_id).toBe('l-test');
  expect(record.stage).toBe('connect');
  expect(record.app_session_id).toBeTruthy();
});

test('批量缓冲达到上限时落盘', () => {
  for (let index = 0; index < 40; index += 1) {
    logEvent('link.phase.change', 'info', { scope: 'acp', to: 'ready' });
  }
  expect(appendLine).toHaveBeenCalledTimes(1);
  flush();
  expect(appendLine).toHaveBeenCalledTimes(1);
});
