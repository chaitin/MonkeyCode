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

/**
 * 少数「诊断价值高于体积」的字段可以更长。
 *
 * 异常消息与调用栈往往是非预期报错的唯一线索，压到 200 字符会把
 * 关键部分截掉（例如 Invalid params 后面紧跟的真正原因）。
 */
const MAX_LONG_TEXT = 600;
const LONG_TEXT_KEYS = new Set([
  'msg',
  'frames',
  'detail',
  'hint',
  'cause_msg',
  'cause2_msg',
]);

function limitFor(key: string): number {
  return LONG_TEXT_KEYS.has(key) ? MAX_LONG_TEXT : MAX_TEXT;
}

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

/**
 * 去掉路径与用户目录，只保留能定位到「哪个包/哪个文件」的形状。
 *
 * 覆盖三端容器前缀：iOS 的 /Users 与 /var/mobile/Containers、
 * Android 的 /data/data、/data/user、/storage/emulated、鸿蒙的 /data/storage。
 * 查询串一律抹掉——报错里带的 URL 常含一次性参数。
 */
function scrubText(value: string, max = MAX_TEXT): string {
  return value
    .replace(/\?[^\s"'<>]*/g, '?<query>')
    .replace(/\/Users\/[^/\s]+\//g, '/Users/<user>/')
    .replace(
      /\/var\/mobile\/Containers\/[^/\s]+\/[^/\s]+\/[^/\s]+/g,
      '/var/mobile/Containers/<kind>/<app>',
    )
    .replace(/\/data\/storage\/el[0-9]+\/[^/\s]+/g, '/data/storage/el<n>/<pkg>')
    .replace(/\/storage\/emulated\/\d+\/[^/\s]+/g, '/storage/emulated/<id>/<pkg>')
    .replace(/\/data\/user\/\d+\/[^/\s]+/g, '/data/user/<id>/<pkg>')
    .replace(/\/data\/data\/[^/\s]+/g, '/data/data/<pkg>')
    .slice(0, max);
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
        out[key] = scrubText(value, limitFor(key));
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

/** 堆栈最多记几帧。够看清「从哪调到哪」，又不至于把整个 bundle 写进去。 */
const MAX_FRAMES = 8;
/** cause 链最多展开几层（error.cause.cause…）。 */
const MAX_CAUSE = 2;

function frameList(stack: string): string[] {
  return stack
    .split('\n')
    .map(line => line.trim())
    .filter(line => /^at\s/.test(line))
    .slice(0, MAX_FRAMES);
}

/**
 * 把错误归一成可排障的字段。
 *
 * 以前只留 code/status/name/首帧，遇到非预期报错时几乎无法定位：
 * 「Invalid params」这类消息的真正原因在 message 或 data 里，首帧也常常是
 * 框架内部（或鸿蒙的 `at construct (native)`）。现在补上：
 *
 * - `msg`：error.message 原文（去路径、去查询串、截 600 字符）
 * - `frames`：最多 8 帧调用栈，用 ` | ` 连接（单行，便于 grep）
 * - `at`：首帧，保留原字段名，兼容旧的日志查询
 * - `cause_*` / `cause2_*`：错误链，向上最多两层
 * - `data`：JSON-RPC 的 error.data 全量（键名敏感的直接丢）
 * - `reason`：从 data.reason 提出来的枚举值，便于聚合
 */
export function errorFields(error: unknown): Record<string, LogScalar> {
  const out: Record<string, LogScalar> = {};
  if (error === null || error === undefined) return out;
  if (typeof error !== 'object') {
    out.error_kind = typeof error;
    if (typeof error === 'string' && error) out.msg = scrubText(error, MAX_LONG_TEXT);
    return out;
  }

  const value = error as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    status?: unknown;
    stack?: unknown;
    data?: unknown;
    cause?: unknown;
  };

  if (typeof value.name === 'string' && value.name) out.name = scrubText(value.name);
  if (typeof value.message === 'string' && value.message) {
    out.msg = scrubText(value.message, MAX_LONG_TEXT);
  }
  if (typeof value.code === 'string' && value.code) out.code = scrubText(value.code);
  else if (typeof value.code === 'number' && Number.isFinite(value.code)) out.code = value.code;
  if (typeof value.status === 'number' && Number.isFinite(value.status)) out.status = value.status;

  if (typeof value.stack === 'string') {
    const frames = frameList(value.stack);
    if (frames.length) {
      out.at = scrubText(frames[0]);
      // 只有一帧时 frames 与 at 重复，不写
      if (frames.length > 1) {
        out.frames = scrubText(frames.join(' | '), MAX_LONG_TEXT);
      }
    }
  }

  // error.data：JSON-RPC 的附加信息（reason、details 等），归一后整体保留
  const data = value.data;
  if (data !== undefined && data !== null) {
    if (typeof data === 'object') {
      const nested = sanitize(data as LogFields);
      if (Object.keys(nested).length) {
        out.data = JSON.stringify(nested).slice(0, MAX_LONG_TEXT);
      }
      const reason = (data as { reason?: unknown }).reason;
      if (typeof reason === 'string' && reason) out.reason = scrubText(reason);
    } else if (typeof data === 'string' && data) {
      out.data = scrubText(data, MAX_LONG_TEXT);
    }
  }

  // 错误链：上层包了下层时，真正的原因通常在 cause 里
  let cause: unknown = value.cause;
  for (let depth = 1; depth <= MAX_CAUSE && cause !== undefined && cause !== null; depth += 1) {
    const prefix = depth === 1 ? 'cause_' : `cause${depth}_`;
    if (typeof cause !== 'object') {
      if (typeof cause === 'string' && cause) {
        out[`${prefix}msg`] = scrubText(cause, MAX_LONG_TEXT);
      }
      break;
    }
    const nested = cause as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
    if (typeof nested.name === 'string' && nested.name) out[`${prefix}name`] = scrubText(nested.name);
    if (typeof nested.message === 'string' && nested.message) {
      out[`${prefix}msg`] = scrubText(nested.message, MAX_LONG_TEXT);
    }
    if (typeof nested.code === 'string' && nested.code) out[`${prefix}code`] = scrubText(nested.code);
    cause = nested.cause;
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
