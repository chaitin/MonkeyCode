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

test('错误记录 code/status/message/调用栈', () => {
  const error = Object.assign(new Error('Invalid params: model_unavailable'), {
    code: 'device_offline',
    status: 409,
    stack: [
      'Error: Invalid params: model_unavailable',
      '    at run (/data/dev/a.ts:1:2)',
      '    at call (/data/dev/b.ts:3:4)',
    ].join('\n'),
  });
  const fields = errorFields(error);
  expect(fields.name).toBe('Error');
  expect(fields.code).toBe('device_offline');
  expect(fields.status).toBe(409);
  // 消息是定位非预期报错的关键，必须留
  expect(fields.msg).toBe('Invalid params: model_unavailable');
  // at 保留首帧；多帧时另给 frames
  expect(fields.at).toBe('at run (/data/dev/a.ts:1:2)');
  expect(fields.frames).toContain('at call (/data/dev/b.ts:3:4)');
});

test('错误链向上记录两层 cause', () => {
  const root = Object.assign(new Error('socket closed'), { code: 'socket_closed_1006' });
  const middle = Object.assign(new Error('查询设备票据失败'), { cause: root });
  const top = new Error('新建任务失败', { cause: middle });
  const fields = errorFields(top);
  expect(fields.msg).toBe('新建任务失败');
  expect(fields.cause_msg).toBe('查询设备票据失败');
  expect(fields.cause2_msg).toBe('socket closed');
  expect(fields.cause2_code).toBe('socket_closed_1006');
});

test('JSON-RPC data 整体保留，敏感键丢弃', () => {
  const error = Object.assign(new Error('Invalid params'), {
    data: { reason: 'configuration_version_required', expectedRevision: 3, token: 'secret' },
  });
  const fields = errorFields(error);
  expect(fields.reason).toBe('configuration_version_required');
  expect(String(fields.data)).toContain('expectedRevision');
  expect(String(fields.data)).not.toContain('secret');
});

test('路径与查询串被抹掉，其余文本保留', () => {
  const error = new Error('open /var/mobile/Containers/Data/Application/ABC/app/x at https://h/p?token=1');
  const fields = errorFields(error);
  expect(String(fields.msg)).toContain('/var/mobile/Containers/<kind>/<app>');
  expect(String(fields.msg)).toContain('?<query>');
  expect(String(fields.msg)).not.toContain('token=1');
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
