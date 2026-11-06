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
/**
 * 消息行的时间戳：同一天只给时分，跨天才补日期。
 *
 * 为什么不一律带日期：一屏几十条消息都写「2026年11月6日 14:03」，
 * 日期会盖过正文；而只写时分又会在跨天后分不清是哪天（T8）。
 * 折中是「今天只写时分，昨天写昨天，再往前才写日期」——
 * 最近的消息保持简短，久远的消息自解释。
 */
export function messageClock(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
  const today = startOfLocalDay(now);
  const day = startOfLocalDay(at);
  if (day === today) return clock;
  // 用日期差而不是 24 小时差：夏令时那天只有 23 小时，减法会算错一天
  const dayDiff = Math.round((today - day) / 86_400_000);
  if (dayDiff === 1) return `昨天 ${clock}`;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const dayText = sameYear
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  return `${dayText} ${clock}`;
}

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
