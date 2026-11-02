/**
 * [INPUT]: 无外部依赖。
 * [OUTPUT]: 把 ISO 时间戳转成「刚刚 / 5 分钟前 / 3 天前 / 2026-10-20」，
 *           以及本机时区自然日的零点（任务列表按天分组用）。
 * [POS]: 相对时间的唯一实现；任务列表与登录页共用，避免两处口径不一致。
 * [PROTOCOL]: 解析失败返回空串，由调用方决定是否显示占位。
 */

/**
 * 相对时间：不到 1 分钟「刚刚」，之后按分/小时/天，超过 30 天给具体日期。
 *
 * 服务端下发 ISO 字符串，解析失败返回空串而不是「Invalid Date」——
 * 后者会直接出现在用户眼前，比什么都不显示更糟。
 */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const diff = Math.max(0, now - at);
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 30 * 24 * 60 * minute) {
    return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  }
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

/**
 * 本机时区当天零点的毫秒时间戳。
 *
 * 任务列表按「今天 / 昨天 / 更早」分组时需要一条明确的自然日边界：
 * 用 UTC 或在时间戳上减 24 小时都会在时区、夏令时切换时错位，
 * 所以统一交给 Date 构造器按本机时区算出当天 00:00。
 */
export function startOfLocalDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 从毫秒时间戳算相对时间。
 *
 * 账号的 `lastUsedAt` 是本地记的毫秒数，不是 ISO 字符串；
 * 单独给一个函数，调用方不用自己转成 ISO 再喂给上一个函数。
 */
export function relativeFromMs(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  return relativeTime(new Date(at).toISOString(), now);
}
