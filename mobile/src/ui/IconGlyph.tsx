/**
 * [INPUT]: 依赖 MonkeyIcon.ttf（Feather 子集，见 scripts/generate-icon-font.py）与主题颜色。
 * [OUTPUT]: 字体图标：用字形代替「✓ ✕ ⌄ ⧉ ✎ ↻ ＋ ⚙」这类手打符号。
 * [POS]: 与 Icon.tsx 并存的第二种图标来源——Icon 用 View 几何画细线图形，
 *        这里用字体字形画需要复杂曲线的图形；两者不可混用同一个位置。
 *        底部 dock 的「设置」用这里的齿轮（settings），自绘版本（两条滑轨）
 *        在几十像素下会被读成「筛选」。
 * [PROTOCOL]: 新增字形时先改 scripts/generate-icon-font.py 的 GLYPHS，
 *             重跑脚本生成字体并同步到三端资源，再在这里登记码点。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { theme } from './theme';
import { useStyles, useTheme } from './ThemeProvider';

/**
 * 字体族名。
 *
 * Android 从 `assets/fonts/<文件名>.ttf` 自动加载，族名取文件名；
 * iOS 走 Info.plist 的 UIAppFonts，族名取字体的 name 表；
 * 鸿蒙走 Index.ets 的 fontResourceByFontFamily，键名由我们自己定。
 * 三处都用 MonkeyIcon。
 */
export const ICON_FONT_FAMILY = 'MonkeyIcon';

/**
 * 字形 → 码点。
 *
 * 码点来自 Feather 4.29.2 的 glyphmap，子集化后码点保持不变；
 * 这里的数值必须与生成的 MonkeyIcon.ttf 的 cmap 一致，改了会显示成豆腐块。
 */
export const ICON_GLYPHS = {
  // 发送键：Feather 的 arrow-up，比自绘细线箭头更实、在圆角方块里更稳
  'arrow-up': 0xf114,
  check: 0xf12b,
  'chevron-down': 0xf12e,
  'chevron-up': 0xf131,
  circle: 0xf137,
  copy: 0xf147,
  disc: 0xf156,
  edit: 0xf160,
  plus: 0xf1c0,
  retry: 0xf1c8,
  settings: 0xf1d3,
  close: 0xf216,
} as const;

export type GlyphName = keyof typeof ICON_GLYPHS;

export interface IconGlyphProps {
  name: GlyphName;
  /** 图标外框边长，默认 20。字形本身按 24×24 设计，会略小于这个框 */
  size?: number;
  color?: string;
  /** 无障碍标签；纯装饰且相邻已有文字时不传 */
  label?: string;
  testID?: string;
}

export function IconGlyph({
  name,
  size: designSize = 20,
  color = theme.color.text,
  label,
  testID,
}: IconGlyphProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  // 与 Icon 同一口径：设计尺寸按显示比例换算成实际字号
  const current = useTheme();
  const size = Math.max(1, Math.round(designSize * current.scale));
  const a11y =
    label === undefined
      ? {}
      : { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: label };

  return (
    <View style={[styles.box, { width: size, height: size }]} testID={testID ?? `glyph-${name}`} {...a11y}>
      <Text
        style={[styles.glyph, { fontSize: size, lineHeight: size, color }]}
        // 字形文本没有阅读价值，读屏只念 label
        accessible={false}>
        {String.fromCodePoint(ICON_GLYPHS[name])}
      </Text>
    </View>
  );
}

const makeStyles = () =>
  StyleSheet.create({
    box: { alignItems: 'center', justifyContent: 'center' },
    glyph: {
      fontFamily: ICON_FONT_FAMILY,
      textAlign: 'center',
      // Android 默认给文本加字体上下留白，会让图标整体偏下几个像素
      includeFontPadding: false,
    },
  });

export default IconGlyph;
