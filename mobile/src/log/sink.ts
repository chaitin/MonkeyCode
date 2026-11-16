/**
 * [INPUT]: 依赖 src/log/context 的公共字段与 src/log/native 的追加接口。
 * [OUTPUT]: 提供事件日志 API：logEvent / createEventLogger / installAppLogging。
 * [POS]: 运行日志的唯一写入口；业务代码只调这里，不自己拼 JSON。
 * [PROTOCOL]: 字段与事件契约见 docs/APP-LOGGING.md；写入必须永远不抛错。
 */

import { trackAppSession, logContext, nextSequence, withContext } from './context';
import { appLogsSupported, appendLine } from './native';
import { sanitize, errorFields } from './redact';
import { shouldKeep } from './sampler';
import type { LogFields, LogLevel, LogRecord } from './types';
import { t } from '../i18n';

/** 批量上限与定时。error 立即发送，避免崩溃前后丢掉最后一条。 */
export const FLUSH_INTERVAL_MS = 500;
export const FLUSH_BATCH = 40;

/** 崩溃时回看的条数；只放内存，不额外落盘。 */
const BREADCRUMB_LIMIT = 100;

let buffer: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
let breadcrumbs: LogRecord[] = [];
let flushFailureReported = false;

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

/** 真正写给原生；失败只报一次，避免日志反过来刷屏。 */
export function flush(): void {
  clearTimer();
  if (!buffer.length) return;
  const payload = buffer.join('\n');
  buffer = [];
  const ok = appendLine(payload);
  // 平台没有原生 sink（鸿蒙、单测）时不是故障，不必提示
  if (!ok && !flushFailureReported && appLogsSupported()) {
    flushFailureReported = true;
    // 用 console 而不是 logEvent，避免失败写入触发递归
    console.warn(t('vx.logWriteFailed'));
  }
}

function schedule(): void {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    flush();
  }, FLUSH_INTERVAL_MS);
}

/** 序列化一条记录；任何字段归一失败都不应阻断其它事件。 */
function serialize(record: LogRecord): string | null {
  try {
    return JSON.stringify(record);
  } catch {
    return null;
  }
}

/**
 * 记一条事件。
 *
 * @param event 点分事件名，如 task.create.fail
 * @param level info / warn / error
 * @param fields 事件私有字段；敏感键与超长文本由 redact 处理
 */
export function logEvent(event: string, level: LogLevel, fields?: LogFields): void {
  try {
    // 没有原生 sink（鸿蒙、单测）时不必缓冲：留着定时器只会在退出时多一次无用的 flush
    if (!appLogsSupported()) return;
    const sequence = nextSequence();
    if (!shouldKeep(event, level, logContext().launch_id, sequence)) return;
    const merged: LogFields = { ...(fields ?? {}) };
    // 允许调用方传 error 对象，统一在这里归一，避免各处重复写
    const error = merged.error;
    if (error !== undefined) {
      delete merged.error;
      Object.assign(merged, errorFields(error));
    }
    const sanitized = sanitize(merged);
    const record: LogRecord = {
      ts: Date.now(),
      event,
      level,
      scope: typeof merged.scope === 'string' ? merged.scope : 'app',
      ...withContext(sanitized),
    } as LogRecord;
    const line = serialize(record);
    if (!line) return;
    breadcrumbs.push(record);
    if (breadcrumbs.length > BREADCRUMB_LIMIT) breadcrumbs.shift();
    buffer.push(line);
    if (level !== 'info' || buffer.length >= FLUSH_BATCH) {
      flush();
    } else {
      schedule();
    }
  } catch {
    // 采集永远不能影响业务
  }
}

/** 日志器：固定 scope，少传一个字段。 */
export function createEventLogger(scope: string) {
  return {
    info(event: string, fields?: LogFields) {
      logEvent(event, 'info', { ...fields, scope });
    },
    warn(event: string, fields?: LogFields) {
      logEvent(event, 'warn', { ...fields, scope });
    },
    error(event: string, fields?: LogFields) {
      logEvent(event, 'error', { ...fields, scope });
    },
  };
}

/** 最近的事件，供崩溃归档或调试查看。 */
export function recentBreadcrumbs(): LogRecord[] {
  return [...breadcrumbs];
}

/**
 * 安装前台/后台与退出前 flush。
 *
 * 只装一次。切前台会换新的 app_session_id，并补一条 app.foreground；
 * 切后台先补 app.background 再 flush，避免进程被系统冻结后丢掉最后一批。
 */
export function installAppLogging(): void {
  if (installed) return;
  installed = true;
  let lastActiveAt = Date.now();
  trackAppSession(
    () => {
      const dwell = Date.now() - lastActiveAt;
      logEvent('app.foreground', 'info', {
        scope: 'app',
        prev_state: 'background',
        ...(dwell > 0 ? { dwell_ms: dwell } : {}),
      });
    },
    () => {
      lastActiveAt = Date.now();
      logEvent('app.background', 'info', { scope: 'app' });
      flush();
    },
  );
}

/** 测试用：清空缓冲与安装状态。 */
export function resetAppLoggingForTests(): void {
  clearTimer();
  buffer = [];
  breadcrumbs = [];
  installed = false;
  flushFailureReported = false;
}
