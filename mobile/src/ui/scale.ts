/**
 * [INPUT]: 无外部依赖，纯常量与纯函数。
 * [OUTPUT]: 显示比例档位（小 85% / 标准 100% / 大 115%）、默认档位与取整工具。
 * [POS]: 尺寸缩放的唯一口径；store/ui 存档位，theme 按档位派生全套尺寸。
 * [PROTOCOL]:
 *   1. **100% 即改造前的界面**，不是「系统字体大小」的映射：
 *      每一档都是相对这份设计基准的整体缩放，用户在设置里主动选择。
 *   2. 缩放的是「视觉尺寸」：字号、间距、圆角、控件高度、页头高度、图标。
 *      **不缩放**安全区 insets、键盘高度、hairline（1px 发丝线）和 pill（999）。
 *      前三者来自系统或物理像素，缩放它们只会让内容错位或糊成一条。
 *   3. 档位字符串进磁盘，比例只在运行时换算：以后调整比例不必迁移旧数据。
 */

import { t } from '../i18n';

/** 显示比例档位。 */
export type DisplayScale = 'compact' | 'standard' | 'large';

export interface DisplayScaleOption {
  key: DisplayScale;
  /** 取值函数：常量表的文案会在模块加载时定下来，切语言不跟着变。 */
  label: () => string;
  /** 相对设计基准的倍数 */
  factor: number;
}

/** 顺序：小 → 标准 → 大。默认取 `standard`。 */
export const DISPLAY_SCALES: readonly DisplayScaleOption[] = [
  { key: 'compact', label: () => t('scale.compact'), factor: 0.85 },
  { key: 'standard', label: () => t('scale.standard'), factor: 1 },
  { key: 'large', label: () => t('scale.large'), factor: 1.15 },
] as const;

export const DEFAULT_DISPLAY_SCALE: DisplayScale = 'standard';

/** 比例倍数；未知档位按默认档处理，脏数据不会让界面塌成 0。 */
export function displayScaleFactor(scale: DisplayScale): number {
  return DISPLAY_SCALES.find(item => item.key === scale)?.factor ?? 1;
}

/** 把磁盘上的任意字符串收窄成已知档位。 */
export function asDisplayScale(value: string | null | undefined): DisplayScale {
  return DISPLAY_SCALES.some(item => item.key === value)
    ? (value as DisplayScale)
    : DEFAULT_DISPLAY_SCALE;
}

/** 档位的展示名；设置页摘要与外观页共用。 */
export function displayScaleLabel(scale: DisplayScale): string {
  return (
    DISPLAY_SCALES.find(item => item.key === scale)?.label() ??
    t('scale.standard')
  );
}

/**
 * 按 0.5 取整。
 *
 * RN 允许小数，但像素取整由系统再做一次：1.4 → 1.5 的差别肉眼看不到，
 * 却能让同一排控件的边线落在同一个像素上，减少逐帧抖动。
 */
function half(value: number): number {
  return Math.round(value * 2) / 2;
}

/**
 * 缩一组数值。
 *
 * @param min 下限；字号用得上（70% 时 micro 只有 7.7，必须在可读范围以上）
 * @param keep 不参与缩放的键（如 pill 的 999）
 */
export function scaleValues<T extends Record<string, number>>(
  base: T,
  factor: number,
  min = 0,
  keep: readonly string[] = [],
): T {
  const out = {} as Record<string, number>;
  for (const [key, value] of Object.entries(base)) {
    out[key] = keep.includes(key) ? value : Math.max(min, half(value * factor));
  }
  return out as T;
}

/**
 * 字号下限。
 *
 * 70% 时 micro 是 11 × 0.7 = 7.7 —— 低于这个值中文的笔画会糊在一起，
 * 读屏软件也报不出可用的字号。9 仍明显小于默认值，比例在观感上依旧成立。
 */
export const MIN_FONT_SIZE = 9;
