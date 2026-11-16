/**
 * [INPUT]: 依赖 i18n 的 time 命名空间。
 * [OUTPUT]: 把 ISO 时间戳转成「刚刚 / 5 分钟前 / 3 天前 / 2026-10-20」，
 *           以及本机时区自然日的零点（任务列表按天分组用）、
 *           消息底部「结束于 昨天 13:09」这类带日期前缀的时钟。
 * [POS]: 相对时间的唯一实现；任务列表与登录页共用，避免两处口径不一致。
 * [PROTOCOL]: 解析失败返回空串，由调用方决定是否显示占位。
 *             相对时间与「昨天」走 i18n；绝对时间（YYYY-MM-DD）保持数字格式，
 *             与 screens 上的口径一致，不随语言变形。
 */

import { t } from '../i18n';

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
  if (diff < minute) return t('time.justNow');
  if (diff < 60 * minute)
    return t('time.minutesAgo', { count: Math.floor(diff / minute) });
  if (diff < 24 * 60 * minute)
    return t('time.hoursAgo', { count: Math.floor(diff / (60 * minute)) });
  if (diff < 30 * 24 * 60 * minute) {
    return t('time.daysAgo', { count: Math.floor(diff / (24 * 60 * minute)) });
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
  if (dayDiff === 1) return t('time.yesterdayClock', { clock });
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const dayText = sameYear
    ? t('time.monthDay', { month: date.getMonth() + 1, day: date.getDate() })
    : t('time.yearMonthDay', {
        year: date.getFullYear(),
        month: date.getMonth() + 1,
        day: date.getDate(),
      });
  // 日期与时分的连接符按语言决定：中文空格，日文同样，英法用逗号＋空格
  return t('time.dayClock', { day: dayText, clock });
}

/**
 * 消息底部的「结束于」时间：时分固定给，日期只在非今天时前置。
 *
 * 今天只写「13:09」，昨天写「昨天 13:09」，再往前按自然日照写「3 天前 13:09」。
 * 不沿用 messageClock 的具体日期：这一行后面紧跟「用时」，
 * 两种日期格式并排会把一小段元信息挤成两套口径。
 */
export function finishedClock(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
  // 用日期差而不是 24 小时差：夏令时那天只有 23 小时，减法会算错一天
  const dayDiff = Math.round(
    (startOfLocalDay(now) - startOfLocalDay(at)) / 86_400_000,
  );
  // 未来时刻（两端时钟偏差）按今天处理，不出现「-1 天前」
  if (dayDiff <= 0) return clock;
  if (dayDiff === 1) return t('time.yesterdayClock', { clock });
  return t('time.daysAgoClock', { count: dayDiff, clock });
}

export function startOfLocalDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 绝对时间：`YYYY-MM-DD HH:mm:ss`（本机时区）。
 *
 * 不调用 `toLocaleString()` / `Intl`：鸿蒙的 RNOH 运行时没有实现
 * 本地化日期格式化，调用会把 `dateFormat not implemented` 当成返回值
 * 直接显示到界面上（设置页就踩过）。getFullYear 这类取值器三端都有。
 *
 * 非法时间戳返回空串，由调用方决定是否显示占位。
 */
export function dateTimeText(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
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
