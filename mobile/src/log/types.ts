/**
 * [INPUT]: 无。
 * [OUTPUT]: 运行日志的事件名、字段与记录形状。
 * [POS]: src/log 的类型基座；只描述数据，不做采集与写入。
 * [PROTOCOL]: 事件与字段契约见 docs/APP-LOGGING.md，改这里必须同步文档。
 */

export type LogLevel = 'info' | 'warn' | 'error';

/** 允许落盘的标量。对象与数组由 redact 展开，不会出现在这里。 */
export type LogScalar = string | number | boolean | null;

/** 调用方传入的字段；未知类型由 redact 归一或丢弃。 */
export type LogFields = Record<string, unknown>;

/** 一条已经过归一、准备序列化的日志。 */
export interface LogRecord extends Record<string, LogScalar | undefined> {
  ts: number;
  event: string;
  level: LogLevel;
  launch_id: string;
  app_session_id?: string;
  scope: string;
  platform: string;
  os_version: string;
  app_version: string;
}

/** 原生模块回给设置页的文件描述。 */
export interface AppLogFile {
  name: string;
  size: number;
  timestamp: number;
}
