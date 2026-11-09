/**
 * [INPUT]: 依赖 react-native 的 Animated。
 * [OUTPUT]: 大标题的折叠动画：随内容上移、到导航行后停住并缩小；有返回钮时右移到它右侧。
 * [POS]: AppNav / ScreenHeader 共用的标题动画，避免两套页头各写一份插值。
 * [PROTOCOL]: 标题是**绝对定位的覆盖层**（top = 状态栏 + 导航行高），不参与内容流：
 *             它不会跟着列表自己走，所以 translateY 要显式等于 -滚动量，
 *             并 clamp 到 -COLLAPSE，滚到位之后标题就钉在导航行里、
 *             内容从它下面穿过去。缩放用 transform 而不是改 fontSize：
 *             native driver 不支持动画字号。
 *             层级由调用方保证：标题 zIndex 必须高于导航行的底色。
 */

import type { Animated } from 'react-native';

/**
 * 从「标题在导航行下方」到「标题缩进导航行」的滚动距离（100% 基准）。
 *
 * 导航行 56、标题上边距 8、折叠后标题 16 号居中（垂直位置 (56-20)/2 = 18），
 * 所以 56 + 8 - 18 = 46。
 */
export const TITLE_COLLAPSE_DISTANCE = 46;

/** 折叠后的字号相对 26 号大标题的比例。 */
const COLLAPSED_SCALE = 16 / 26;

/** 返回钮宽度 36 + 与标题的间距 6：折叠后标题要让到它右边。 */
export const TITLE_BACK_OFFSET = 42;

export interface CollapsingTitleOptions {
  /** 页面有返回钮：折叠后标题右移，落在返回钮右边 */
  hasBack?: boolean;
  titlePaddingTop?: number;
  titleLineHeight?: number;
  /** 导航行高度；默认 56。显示比例变小时折叠终点要跟着变 */
  navHeight?: number;
}

/**
 * 标题的 transform。
 *
 * 不传 scrollY（静态截图、测试）时返回 undefined，标题保持展开态。
 */
export function collapsingTitleTransform(
  scrollY: Animated.Value | undefined,
  {
    hasBack = false,
    titlePaddingTop = 12,
    titleLineHeight = 30,
    navHeight = 56,
  }: CollapsingTitleOptions = {},
):
  | {
      transform: (
        | { translateY: Animated.AnimatedInterpolation<number> }
        | { translateX: Animated.AnimatedInterpolation<number> }
        | { scale: Animated.AnimatedInterpolation<number> }
      )[];
      transformOrigin: string;
    }
  | undefined {
  if (!scrollY) return undefined;

  /*
    标题自己是绝对定位的，不会随内容上移，所以这里直接跟滚动量反向走：
    滚多少就上移多少，到折叠距离之后停住——这就是「推到导航行里固定」。

    折叠距离按导航行高度等比换算：100% 时是 46（56 导航行），
    缩放后折叠后的字号也同步变小，终点仍落在导航行中心。
  */
  const collapseDistance = (TITLE_COLLAPSE_DISTANCE / 56) * navHeight;
  const translateY = scrollY.interpolate({
    inputRange: [0, collapseDistance],
    // 缩放后的文字行框中心对齐导航行中心，而非按滚动距离猜测终点。
    outputRange: [
      0,
      -(
        navHeight +
        titlePaddingTop -
        (navHeight - titleLineHeight * COLLAPSED_SCALE) / 2
      ),
    ],
    extrapolate: 'clamp',
  });

  const translateX = hasBack
    ? scrollY.interpolate({
        inputRange: [0, collapseDistance],
        outputRange: [0, TITLE_BACK_OFFSET * (navHeight / 56)],
        extrapolate: 'clamp',
      })
    : null;

  const scale = scrollY.interpolate({
    inputRange: [0, collapseDistance],
    outputRange: [1, COLLAPSED_SCALE],
    extrapolate: 'clamp',
  });

  return {
    // 缩放要以左上角为原点，否则缩小时标题会往中间漂
    transformOrigin: 'left top',
    transform: translateX
      ? [{ translateY }, { translateX }, { scale }]
      : [{ translateY }, { scale }],
  };
}
