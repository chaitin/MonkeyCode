/**
 * [INPUT]: 依赖 sink / context / native 三个子模块。
 * [OUTPUT]: 汇总导出运行日志的公开 API。
 * [POS]: 业务代码只从这里 import；不直接依赖 sink 或原生桥。
 * [PROTOCOL]: 事件与字段契约见 docs/APP-LOGGING.md。
 */

export {
  createEventLogger,
  flush,
  installAppLogging,
  logEvent,
  recentBreadcrumbs,
  resetAppLoggingForTests,
  FLUSH_BATCH,
  FLUSH_INTERVAL_MS,
} from './sink';
export {
  currentAppSession,
  logContext,
  resetLogContextForTests,
  setLogScopeContext,
} from './context';
export {
  appLogsSupported,
  currentLogFile,
  LAUNCH_ID,
  listAppLogs,
  resolveLaunchId,
  shareAppLog,
} from './native';
export type { AppLogFile, LogFields, LogLevel, LogRecord } from './types';
