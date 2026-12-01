/**
 * [INPUT]: 读取应用当前语言，按该语言显示上下文长度。
 * [OUTPUT]: 提供上下文窗口与模型名等「面向界面」的文本工具。
 * [POS]: 模型展示口径的唯一来源；设置页、新建任务、模型选择器都调这里，
 *        表单也复用同一格式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { currentLocale } from '../i18n';

export function formatTokenCount(tokens: number): string {
  return tokens.toLocaleString(currentLocale());
}

/** 上下文窗口按 1024 折算，不按 1000（T32）。 */
const CONTEXT_UNIT = 1024;

/** 不足 1M 时只缩写整二进制 K，其余值显示确切 Token 数。1M 起保留一位小数。 */
export function formatContextWindow(tokens: number | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return '';
  }
  if (tokens < CONTEXT_UNIT) return String(Math.round(tokens));
  const kilo = tokens / CONTEXT_UNIT;
  if (kilo < CONTEXT_UNIT) return Number.isInteger(kilo) ? `${kilo}K` : formatTokenCount(tokens);
  const millions = Math.round((kilo / CONTEXT_UNIT) * 10) / 10;
  return `${formatTokenCount(millions)}M`;
}
