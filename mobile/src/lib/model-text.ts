/**
 * [INPUT]: 无依赖，只做数字到展示文本的换算。
 * [OUTPUT]: 提供上下文窗口与模型名等「面向界面」的文本工具。
 * [POS]: 模型展示口径的唯一来源；设置页、新建任务、模型选择器都调这里，
 *        不要在各自文件里再写一份。
 */

/** 上下文窗口按 1024 折算，不按 1000（T32）。 */
const CONTEXT_UNIT = 1024;

/**
 * 上下文窗口 → 展示文本。
 *
 * 规则（都按 1024 进制）：
 * - 小于 1024 原样取整（512 → `512`）；
 * - 小于 1M 按 K 取整（131072 → `128K`，200000 → `195K`）；
 * - 1M 及以上按 M，最多一位小数，`.0` 直接抹掉
 *   （1048576 → `1M`，1300000 → `1.2M`）。
 *
 * 为什么是 1024 而不是 1000：上游给的是二进制写法，模型卡上写的
 * 「128K」在协议里就是 131072。按 1000 折算会显示成「131K」，
 * 用户拿它和模型卡对不上；而且 1M 的真实值 1048576 除以 1e6 是
 * 1.048576，保留一位小数就成了 `1.0M` —— 明明是一整兆却带着小数。
 */
export function formatContextWindow(tokens: number | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return '';
  }
  if (tokens < CONTEXT_UNIT) return String(Math.round(tokens));
  const kilo = tokens / CONTEXT_UNIT;
  if (kilo < CONTEXT_UNIT) return `${Math.round(kilo)}K`;
  const millions = Math.round((kilo / CONTEXT_UNIT) * 10) / 10;
  return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
}
