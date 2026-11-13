/**
 * [INPUT]: 依赖 React Native 的 console 与全局标记。
 * [OUTPUT]: 提供带统一前缀与耗时的分阶段日志。
 * [POS]: 全应用诊断输出；登录链路排查的主要手段。
 * [PROTOCOL]: 看日志：adb logcat -s ReactNativeJS:V
 *
 * release 包里 Hermes 默认仍会把 console.* 转到 ReactNativeJS 这个 tag，
 * 但为了不污染生产环境，默认只在 __DEV__ 下输出；需要长期观察时打开
 * `setLogEnabled(true)`。
 */

const PREFIX = '[MonkeyAI]';

/**
 * 默认只在开发构建中输出；需要排查时可显式打开。
 */
let enabled = __DEV__;

export function setLogEnabled(next: boolean): void {
  enabled = next;
}

export function isLogEnabled(): boolean {
  return enabled;
}

function emit(level: 'log' | 'warn' | 'error', scope: string, message: string, extra?: unknown): void {
  if (!enabled) return;
  const line = `${PREFIX} ${scope} ${message}`;
  if (extra === undefined) {
    console[level](line);
  } else {
    console[level](line, extra);
  }
}

/**
 * 创建某个模块的日志器。
 *
 * 用法：
 *   const log = createLogger('auth');
 *   log.info('signIn 开始', { serverUrl });
 *   const done = log.timed('换票');   // 返回一个收尾函数
 */
export function createLogger(scope: string) {
  return {
    info(message: string, extra?: unknown) {
      emit('log', scope, message, extra);
    },
    warn(message: string, extra?: unknown) {
      emit('warn', scope, message, extra);
    },
    error(message: string, extra?: unknown) {
      emit('error', scope, message, extra);
    },
    /** 记录一步的开始与耗时；返回收尾函数，调用后打印「成功/失败 + 毫秒」。 */
    timed(message: string): (failure?: unknown) => void {
      const started = Date.now();
      emit('log', scope, `${message} …`);
      return (failure?: unknown) => {
        const cost = Date.now() - started;
        if (failure === undefined) {
          emit('log', scope, `${message} ✓ ${cost}ms`);
        } else {
          emit('error', scope, `${message} ✗ ${cost}ms`, describeError(failure));
        }
      };
    },
  };
}

/** 把未知错误打成可读的一行，包含 name / code / message / stack 首行。 */
export function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const coded = error as Error & {
      code?: unknown;
      status?: unknown;
      data?: unknown;
    };
    const out: Record<string, unknown> = {
      name: error.name,
      message: error.message,
    };
    if (coded.code !== undefined) out.code = coded.code;
    if (coded.status !== undefined) out.status = coded.status;
    /*
      JSON-RPC 的 InvalidParams 只给一句通用的 "Invalid params"，
      真正的原因在 `data.reason` 里（model_unavailable、
      configuration_version_required、invalid_expectedRevision…）。
      不打出来的话，所有参数错误在日志里长得一模一样，没法排查。
    */
    if (coded.data !== undefined) out.data = coded.data;
    const firstFrame = error.stack?.split('\n')[1]?.trim();
    if (firstFrame) out.at = firstFrame;
    return out;
  }
  if (typeof error === 'string') return { value: error };
  try {
    return { value: JSON.stringify(error) };
  } catch {
    return { value: String(error) };
  }
}

/**
 * 取错误对象的 code。
 *
 * 服务端错误、传输层错误与帧超限错误都用 `code` 表达原因；
 * 没有 code 就返回 undefined，由调用方决定占位，不要编一个。
 */
export function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : undefined;
}

/** 打码：只保留首尾若干字符，用于日志里出现 token / code 时。 */
export function maskSecret(value: string | undefined | null, keep = 6): string {
  if (!value) return '(empty)';
  if (value.length <= keep * 2) return `${value.slice(0, 2)}…(${value.length})`;
  return `${value.slice(0, keep)}…${value.slice(-keep)}(${value.length})`;
}
