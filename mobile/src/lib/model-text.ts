/**
 * [INPUT]: 无依赖，只做数字到展示文本的换算。
 * [OUTPUT]: 提供上下文窗口与模型名等「面向界面」的文本工具。
 * [POS]: 模型展示口径的唯一来源；设置页、新建任务、模型选择器都调这里，
 *        不要在各自文件里再写一份。
 */

/**
 * 上下文窗口 → 展示文本。
 *
 * 规则：
 * - 小于 1000 原样取整（512 → `512`）；
 * - 小于 1M 按 K 取整（200000 → `200K`，128500 → `129K`）；
 * - 1M 及以上按 M，最多一位小数，`.0` 直接抹掉
 *   （1048576 → `1M`，1300000 → `1.3M`）。
 *
 * 最后一条是重点：服务端给的真实值是 1048576（1M tokens 的二进制写法），
 * 除以 1e6 得 1.048576，保留一位小数就成了 `1.0M` —— 明明是一整兆，
 * 却写着小数，读起来像「差一点点」。
 */
export function formatContextWindow(tokens: number | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return '';
  }
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}K`;
  const millions = Math.round((tokens / 1_000_000) * 10) / 10;
  return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
}
