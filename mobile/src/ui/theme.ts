/**
 * [INPUT]: 无外部依赖，纯数值与颜色常量；颜色来自 palettes.ts。
 * [OUTPUT]: 全应用唯一的间距、圆角、字号、字重 token，以及 Theme 类型。
 * [POS]: 视觉参数的单一来源。色值取自 .monkeyai 手机原型（深色为主，浅色为对照）。
 * [PROTOCOL]: 改色值看 docs/UI-REFACTOR-PLAN.md §P0 的令牌对照表；
 *             组件里读颜色必须用 useTheme()/useStyles()，不要直接读 theme.color。
 */

import { createTypography, typography, type Typography } from './typography';
import { createElevation } from './elevation';
export { monoFont } from './typography';

import {
  DEFAULT_ACCENT,
  darkPalette,
  lightPalette,
  withAccent,
  withPrimary,
  type AccentName,
  type Palette,
  type ResolvedMode,
} from './palettes';
import {
  DEFAULT_DISPLAY_SCALE,
  MIN_FONT_SIZE,
  displayScaleFactor,
  scaleValues,
  type DisplayScale,
} from './scale';

/**
 * 间距只用这七档。桌面端是 4/8/12/16/24，手机端多一并列按钮时才用 xxs。
 * 不要在 StyleSheet 里写裸数字，否则改口径时要逐个找。
 */
export const space = {
  xxs: 2,
  xs: 4,
  sm: 8,
  gap: 12,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

/**
 * 圆角。卡片用 18（原型 .list / .surf），与桌面端 --radius 不同：
 * 手机端卡片更圆，是为了在窄屏上让「一块一块」的分组读得出来。
 */
export const radius = {
  xs: 4,
  sm: 6,
  md: 10,
  lg: 14,
  xl: 18,
  card: 18,
  /** 设置页与工作区的分组卡；原型是 16，比列表卡略方一点 */
  group: 16,
  pill: 999,
} as const;

/** Legacy numeric aliases for geometry and external consumers; UI text uses typography roles. */
export const font = {
  h1: typography.display.fontSize,
  title: typography.title.fontSize,
  body: typography.body.fontSize,
  rowTitle: typography.listTitle.fontSize,
  caption: typography.description.fontSize,
  meta: typography.caption.fontSize,
  tiny: typography.description.fontSize,
  micro: typography.caption.fontSize,
  code: typography.code.fontSize,
};

export const lineHeight = {
  h1: typography.display.lineHeight,
  title: typography.title.lineHeight,
  body: typography.body.lineHeight,
  caption: typography.description.lineHeight,
  code: typography.code.lineHeight,
};

/**
 * 字重只用四档。RN 的 fontWeight 在 Android 上映射到系统的 400/500/600/700，
 * 不要用 'bold' 这类关键字，数值更可预期。
 */
export const weight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

/**
 * 内容层顶部两角的弧度。
 *
 * 改造后不再有「白色纸面压住深色头部」的叠层，这个 token 已无调用点；
 * 保留导出是为了让 tests 与旧代码在过渡期内不报错，P9 之后可以删。
 */
export const SHEET_RADIUS = radius.card;

/** 主题对象：颜色 + 全静态刻度。组件拿到的就是这个结构。 */
export interface Theme {
  color: Palette;
  mode: ResolvedMode;
  accent: AccentName;
  /** 当前显示比例档位与倍数；需要按比例算尺寸的地方读它 */
  displayScale: DisplayScale;
  scale: number;
  space: typeof space;
  radius: typeof radius;
  typography: Typography;
  elevation: ReturnType<typeof createElevation>;
  font: typeof font;
  lineHeight: typeof lineHeight;
  weight: typeof weight;
  circle: number;
  pillHeight: number;
  /** 设备胶囊的高度（原 32），随比例缩放 */
  chipHeight: number;
  /** 页头返回钮的边长（原 36），随比例缩放 */
  backButton: number;
  hairline: number;
  /** 吸顶导航行高度（不含状态栏），已按显示比例缩放 */
  navHeight: number;
  /** 大标题块高度（不含状态栏），已按显示比例缩放 */
  titleBlock: number;
  /** 滚动内容底部的让位：胶囊高 + 间距 + 上移量 + 余量，已缩放 */
  dockInset: number;
  /**
   * 页面左右内距：大标题、分组小标题、卡片、滚动内容共用这一个值。
   *
   * 以前各页面各写各的（14 / 16 / 20 / 22 / 24），大标题用 24、列表内容用 14，
   * 一屏里会出现三条竖线。统一到这里之后，改一处就全对齐。
   */
  gutter: number;
  dock: {
    height: number;
    gap: number;
    /** 整条胶囊相对「导航栏 + gap」再上移多少 */
    lift: number;
    padding: number;
    /** tab 之间的横向间距 */
    tabGap: number;
    fab: number;
  };
}

/** 底部浮动胶囊导航（BottomTabs）的尺寸。导出给测试断言用。 */
export const dock = {
  height: 84,
  gap: 12,
  /**
   * 胶囊整体上移量。
   *
   * 取 10：再小看不出变化（原来离导航条太近），再大就离开拇指舒适区，
   * 单手托手机时那颗「＋」需要伸手指才够得着。
   */
  lift: 10,
  /**
   * 胶囊内边距。
   *
   * 取 16：玻璃块高 = height - 2 * padding = 52，正好与中间那颗「新建任务」
   * 等高，四个入口的玻璃块与实心按钮同一条上下边线。
   *
   * 同时决定了左右两端的呼吸：第一个与最后一个 tab 距胶囊圆角有 10，
   * 点击区不再紧贴外框。之前取 6 时两端几乎贴着圆角，视觉与手感上都挤。
   */
  padding: 16,
  /**
   * tab 之间的横向间距。
   *
   * 取 10：四格均分后每格偏宽，靠这道间距把它们拆成四个独立的点击区，
   * 中间那颗「新建任务」两侧也因此有呼吸，不与相邻 tab 的玻璃块贴在一起。
   */
  tabGap: 10,
  /** 新建按钮高度：落得进玻璃块（height - 2 * padding）内，又比 tab 图标醒目 */
  fab: 52,
} as const;

/**
 * 按显示比例派生整套尺寸。
 *
 * 100% 是标准档，与设计基准一致。缩放的是「视觉尺寸」，
 * 不包含 hairline（1px 发丝线）与 pill（999，永远取整圆）。
 * 字号另有下限：见 scale.ts 的 MIN_FONT_SIZE。
 */
function scaledSizes(displayScale: DisplayScale) {
  const factor = displayScaleFactor(displayScale);
  const s = scaleValues(space, factor);
  const textStyles = createTypography(factor);
  return {
    space: s,
    radius: scaleValues(radius, factor, 0, ['pill']),
    typography: textStyles,
    font: {
      ...scaleValues(font, factor, MIN_FONT_SIZE),
      code: textStyles.code.fontSize,
    },
    lineHeight: scaleValues(lineHeight, factor, MIN_FONT_SIZE),
    dock: scaleValues(dock, factor, 1),
    circle: Math.max(1, Math.round(44 * factor)),
    pillHeight: Math.max(1, Math.round(52 * factor)),
    chipHeight: Math.max(1, Math.round(32 * factor)),
    backButton: Math.max(1, Math.round(36 * factor)),
    /** 页面左右内距与大标题同一口径；缩放后仍是一条竖线 */
    gutter: Math.max(1, Math.round(s.md * 2) / 2),
    navHeight: Math.max(1, Math.round(52 * factor)),
    titleBlock: Math.max(1, Math.round(46 * factor)),
  };
}

/** 组装一个完整 Theme。ThemeProvider 用它产出 context 值。 */
export function makeTheme(
  mode: ResolvedMode,
  accent: AccentName = DEFAULT_ACCENT,
  displayScale: DisplayScale = DEFAULT_DISPLAY_SCALE,
): Theme {
  const base = mode === 'dark' ? darkPalette : lightPalette;
  const sizes = scaledSizes(displayScale);
  return {
    color: withAccent(base, mode, accent),
    mode,
    accent,
    displayScale,
    scale: displayScaleFactor(displayScale),
    weight,
    elevation: createElevation(mode),
    hairline: 1,
    ...sizes,
    dockInset:
      sizes.dock.height + sizes.dock.gap + sizes.dock.lift + sizes.space.md,
  };
}

/**
 * 用一个**任意主色**组装 Theme。
 *
 * 换主题色时的渐变要用它：过渡期间每一帧都传入插值出来的中间色，
 * 整页表面随之平滑变化，而不是盖一层单色遮罩。
 * accent 只用来标记「用户选的是哪一档」，颜色以 primary 为准。
 */
export function makeThemeWithPrimary(
  mode: ResolvedMode,
  primary: string,
  accent: AccentName = DEFAULT_ACCENT,
  displayScale: DisplayScale = DEFAULT_DISPLAY_SCALE,
): Theme {
  const base = mode === 'dark' ? darkPalette : lightPalette;
  const sizes = scaledSizes(displayScale);
  return {
    color: withPrimary(base, mode, primary),
    mode,
    accent,
    displayScale,
    scale: displayScaleFactor(displayScale),
    weight,
    elevation: createElevation(mode),
    hairline: 1,
    ...sizes,
    dockInset:
      sizes.dock.height + sizes.dock.gap + sizes.dock.lift + sizes.space.md,
  };
}

/**
 * 静态兜底主题（深色）。
 *
 * 只给「不在 React 树里」的地方用：模块级常量、测试、图标默认色。
 * 组件里必须用 useTheme()，否则切主题不会生效。
 */
export const theme = makeTheme('dark');

/**
 * 滚动内容底部要留出的空白（100% 基准）。
 *
 * 组件里应当用 `theme.dockInset`：它会随显示比例缩放。
 * 这个常量只留给「没有主题上下文」的地方与测试当基准值。
 */
export const dockInset = dock.height + dock.gap + dock.lift + space.md;
