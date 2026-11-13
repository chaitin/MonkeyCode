/**
 * [INPUT]: 无；只做纯函数归一。
 * [OUTPUT]: 提供字段脱敏、URL 归一、错误信息提取与大小分桶。
 * [POS]: 运行日志的隐私边界；所有落盘字段都必须先过这里。
 * [PROTOCOL]: 红线见 docs/APP-LOGGING.md 第 7 节；新增字段先确认不属于敏感类别。
 */

import type { LogFields, LogScalar } from './types';

/** 键名命中即丢弃。宁可少一个字段，也不要赌某个服务端不回显。 */
const FORBIDDEN_KEY =
  /token|secret|password|passwd|authorization|cookie|credential|ticket|code_verifier|private_key/i;

/** 单个字符串的上限。日志是排障线索，不是正文备份。 */
export const MAX_TEXT = 200;

/** 归一对象的最大深度与数组长度。 */
const MAX_DEPTH = 3;
const MAX_ARRAY = 10;

function isScalar(value: unknown): value is LogScalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

/** 去掉路径与用户目录，只保留能定位到「哪个包/哪个文件」的形状。 */
function scrubText(value: string): string {
  return value
    .replace(/\/Users\/[^/\s]+\//g, '/Users/<user>/')
    .replace(/\/data\/user\/\d+\/[^/\s]+/g, '/data/user/<id>/<pkg>')
    .replace(/\/data\/data\/[^/\s]+/g, '/data/data/<pkg>')
    .slice(0, MAX_TEXT);
}

/**
 * 把任意字段归一成可序列化的标量集合。
 *
 * 规则：键名敏感直接丢；字符串截断并去用户目录；数字只保留有限值；
 * 对象展开到 3 层、数组最多 10 项；其余类型（函数、symbol、Error）
 * 一律丢弃，避免 JSON.stringify 产生 "{}" 之类无信息的值。
 */
export function sanitize(fields: LogFields | undefined, depth = 0): Record<string, LogScalar> {
  const out: Record<string, LogScalar> = {};
  if (!fields) return out;
  for (const [key, value] of Object.entries(fields)) {
    if (FORBIDDEN_KEY.test(key)) continue;
    if (value === undefined) continue;
    if (isScalar(value)) {
      if (typeof value === 'string') {
        if (!value) continue;
        out[key] = scrubText(value);
      } else if (typeof value === 'number') {
        if (Number.isFinite(value)) out[key] = value;
      } else {
        out[key] = value;
      }
      continue;
    }
    if (depth >= MAX_DEPTH) continue;
    if (Array.isArray(value)) {
      out[key] = value
        .filter(item => isScalar(item) || typeof item === 'object')
        .slice(0, MAX_ARRAY)
        .map(item =>
          isScalar(item)
            ? typeof item === 'string'
              ? scrubText(item)
              : item
            : JSON.stringify(sanitize(item as LogFields, depth + 1)),
        )
        .join(',')
        .slice(0, MAX_TEXT);
      continue;
    }
    if (typeof value === 'object') {
      const nested = sanitize(value as LogFields, depth + 1);
      if (Object.keys(nested).length) out[key] = JSON.stringify(nested).slice(0, MAX_TEXT);
    }
  }
  return out;
}

/** 提取 host[:port]；解析失败返回 undefined，绝不回退到整条地址。 */
export function hostOf(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.host || undefined;
  } catch {
    return undefined;
  }
}

/** 把路径里的 uuid、长数字、会话 id 换成占位符，便于聚合。 */
export function pathTemplate(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  let path = value;
  try {
    path = new URL(value, 'https://placeholder.invalid').pathname;
  } catch {
    /* 已经是路径就原样处理 */
  }
  return (
    path
      .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/{id}')
      .replace(/\/\d{2,}(?=\/|$)/g, '/{n}')
      .replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, '/{id}')
      .slice(0, MAX_TEXT) || undefined
  );
}

/** 把错误归一成 code / status / name / 首帧；不保留 message 原文。 */
export function errorFields(error: unknown): Record<string, LogScalar> {
  const out: Record<string, LogScalar> = {};
  if (error === null || error === undefined) return out;
  if (typeof error !== 'object') {
    out.error_kind = typeof error;
    return out;
  }
  const value = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    stack?: unknown;
    data?: unknown;
  };
  if (typeof value.name === 'string' && value.name) out.name = scrubText(value.name);
  if (typeof value.code === 'string' && value.code) out.code = scrubText(value.code);
  else if (typeof value.code === 'number' && Number.isFinite(value.code)) out.code = value.code;
  if (typeof value.status === 'number' && Number.isFinite(value.status)) out.status = value.status;
  if (typeof value.stack === 'string') {
    const frame = value.stack.split('\n').find(line => /^\s+at\s/.test(line));
    if (frame) out.at = scrubText(frame.trim());
  }
  // JSON-RPC 的 data 只保留枚举型 reason，其余一律不落盘
  const data = value.data;
  if (data && typeof data === 'object') {
    const reason = (data as { reason?: unknown }).reason;
    if (typeof reason === 'string' && reason) out.reason = scrubText(reason);
  }
  return out;
}

/** 字节数分桶；不记录精确大小，避免暴露文件内容特征。 */
export function bytesBucket(bytes: number | undefined | null): string | undefined {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) return undefined;
  if (bytes < 64 * 1024) return '<64KB';
  if (bytes < 1024 * 1024) return '64KB-1MB';
  if (bytes < 10 * 1024 * 1024) return '1MB-10MB';
  return '>10MB';
}

/** 机器标识只留前 8 位，够关联同一台设备，又不足以还原完整 id。 */
export function shortId(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  return value.slice(0, 8);
}
