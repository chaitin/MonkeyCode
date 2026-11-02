/**
 * 页头唯一的背景层：实时背景模糊 + 向下消失的 alpha 蒙版。
 * 不作用于标题文字，不参与列表布局，也不在大标题后另铺一条背景。
 * 蒙版裁剪整个模糊结果（包括染色），而不是用实心渐变盖住列表。
 *
 * [INPUT]: 依赖 @react-native-oh-tpl/blur 的鸿蒙/原生模糊组件与
 *          @react-native-masked-view 的蒙版。
 * [OUTPUT]: 页头磨砂层，透明度随滚动量淡入。
 * [POS]: AppNav 的背景；决定状态栏和导航行下面那一片是磨砂还是实心色。
 * [PROTOCOL]:
 *   1. 鸿蒙能走模糊分支的前提是 `has('BlurView') && has('RNCMaskedView')` 都为真，
 *      由 harmony 侧 PackageProvider.cpp 的 BlurPackage / MaskedPackage 提供。
 *      任一为假就降级成实心色（见末尾分支）。
 *   2. **鸿蒙的 blur 用的是本仓改造过的 rnoh_blur**（harmony/entry/src/main/cpp/headerblur）。
 *      上游 har 用 FOREGROUND_BLUR_STYLE（内容模糊），糊不到背后的列表，
 *      页头会显示成一块实心色 —— 出这个现象先查那份副本还在不在。
 *   3. 蒙版窗口固定在屏幕内，不能向负坐标平移：屏幕外的黑底会被卷进状态栏。
 */
import React, { useContext, useEffect, useState } from 'react';
import { Animated, Image, Platform, StyleSheet, UIManager, View } from 'react-native';
import { AndroidBackgroundBlur } from '../ui/android-background-blur';
import { useTheme } from '../ui/ThemeProvider';
import { HeaderEffectsContext } from '../ui/header-effects';

export const HEADER_FADE_HEIGHT = 64;
const MASK_STEPS = 64;
const FADE_IMAGE = require('../assets/header-fade.png');

/**
 * 页头底色染色的不透明度。
 *
 * 这一层压在模糊结果之上，用页面背景色把页头与页面统一成一种底色
 * （否则白色任务卡片的模糊会变成一条独立的白条）。
 *
 * **这是「内容能不能透过页头看见」的旋钮**：浅色主题下卡片是白的、页面底也是
 * 浅灰，染色太重时两者只差几个色阶，列表滚上去看起来就是「被遮住」。
 * 0.7 时实测白卡透过页头 ≈ (246,246,244)，与底色 (243,242,240) 几乎同色，
 * 整条页头是一片空的浅色带；降到 0.35 才有可辨的内容轮廓。
 * 调大更「干净」，调小更「透气」，两者不可兼得。
 */
export const HEADER_TINT_OPACITY = 0.7;

/**
 * 渐隐带相对导航行底部的偏移（可为负）。
 *
 * 几何关系（`root` 顶部为 0，`inset` 是状态栏高度）：
 *   导航行          [0, inset + navHeight]
 *   大标题文字      [inset + navHeight + gap, + titleLineHeight]
 *   标题文字 3/4 处 inset + navHeight + gap + 0.75 × titleLineHeight
 *
 * 渐隐带**在标题文字 3/4 处结束**（该点 alpha 归零，之下内容完整可见）。
 * 所以渐隐带 = [3/4 处 − HEADER_FADE_HEIGHT, 3/4 处]，
 * 相对导航行底的偏移因此是负数：34.5 − 64 = −29.5。
 *
 * 为什么终点而不是起点落在 3/4：起点落在 3/4 时，导航行到 3/4 之间是**全遮挡**的
 * 实心带，列表推到标题下方就整块消失（真机截图：标题与首行之间是一条空的浅色带）。
 * 终点落在 3/4，内容从导航行下方就开始透气，到标题 3/4 处完全清楚，
 * 与安卓/iOS 上「模糊一直铺到状态栏」的观感一致。
 *
 * @param gap 标题上方的留白（`theme.space.gap`）
 * @param titleLineHeight 大标题行高（`theme.lineHeight.h1`）
 */
export function headerFadeTopOffset(gap: number, titleLineHeight: number): number {
  return gap + titleLineHeight * 0.75 - HEADER_FADE_HEIGHT;
}

/** 平滑衰减，两端斜率为零；一条 1dp 的蒙版带只改变透明度，不重复采样背景。 */
export function headerMaskAlpha(index: number): number {
  const t = Math.max(0, Math.min(1, index / (MASK_STEPS - 1)));
  return 1 - t * t * (3 - 2 * t);
}

type NativeLayers = {
  Blur: React.ComponentType<any>;
  Mask: React.ComponentType<any>;
};
let layers: NativeLayers | null | undefined;
/* 安卓走自绘层：模糊和渐隐在同一次绘制里完成，MaskedView 的离屏层会把 RenderEffect 裁掉。 */
const AndroidHeaderBlur = AndroidBackgroundBlur;

function nativeLayers(): NativeLayers | null {
  if (layers !== undefined) return layers;
  try {
    const has = (name: string) => UIManager.hasViewManagerConfig(name);
    if (!has(Platform.OS === 'android' ? 'AndroidBlurView' : 'BlurView') || !has('RNCMaskedView')) {
      return (layers = null);
    }
    layers = {
      Blur: require('@react-native-community/blur').BlurView,
      Mask: require('@react-native-masked-view/masked-view').default,
    };
  } catch {
    layers = null;
  }
  return layers;
}

export function HeaderBackdrop({
  scrollY,
  topInset,
  navHeight,
  fadeTopOffset = 0,
  fadeHeight = HEADER_FADE_HEIGHT,
  sourceNativeID,
}: {
  scrollY?: Animated.Value;
  topInset: number;
  navHeight: number;
  /**
   * 渐隐带相对导航行底部的偏移（可为负）。
   *
   * 传 `headerFadeTopOffset(...)` 时渐隐在「大标题文字 3/4 处」结束，
   * 内容从导航行下方就开始透气；不传则紧贴导航行底（旧行为）。
   * 蒙版里不透明段是 flex:1，总高变化会让它自动伸缩，渐隐带本身仍是
   * `fadeHeight` 高。
   */
  fadeTopOffset?: number;
  /**
   * 渐隐带高度，默认 HEADER_FADE_HEIGHT（64）。
   *
   * 双行固定标题只需要在导航行下沿收一点，用 64 会拖出一条过长的灰雾；
   * 传小值即可让渐变边界贴近状态行。Android 原生层按同名 prop 同步。
   */
  fadeHeight?: number;
  /** Android 的明确采样目标，避免嵌套页面的同名节点命中外层标题。 */
  sourceNativeID?: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  const effectsAllowed = useContext(HeaderEffectsContext);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (!scrollY) return;
    const id = scrollY.addListener(({ value }) => setScrolled(value > 0));
    return () => scrollY.removeListener(id);
  }, [scrollY]);
  if (!scrollY) return null;
  const native = nativeLayers();
  const opacity = scrollY.interpolate({
    inputRange: [0, 8, 28], outputRange: [0, 0.5, 1], extrapolate: 'clamp',
  });
  // 采样窗口固定在屏幕内，不能向负坐标平移：屏幕外的黑底会被卷进状态栏。
  const height = topInset + navHeight + fadeTopOffset + fadeHeight;
  const mask = (
    <View style={styles.fill} collapsable={false}>
      <View style={styles.opaque} />
      {/* 单张连续 alpha 纹理，避免分段 View 在像素取整时留下水平接缝。 */}
      <Image source={FADE_IMAGE} resizeMode="stretch" style={[styles.fade, { height: fadeHeight }]} />
    </View>
  );
  const content = effectsAllowed && scrolled && AndroidHeaderBlur ? (
    <AndroidHeaderBlur style={styles.fill} sourceNativeID={sourceNativeID} fadeHeight={fadeHeight} />
  ) : native && effectsAllowed && scrolled ? (
    <native.Mask style={styles.fill} maskElement={mask} androidRenderingMode="hardware">
      <native.Blur
        style={styles.fill}
        blurType={theme.mode === 'dark' ? 'dark' : 'light'}
        blurAmount={12}
        {...(Platform.OS === 'android' ? { blurRadius: 10, overlayColor: 'transparent' } : {})}
      />
    </native.Mask>
  ) : (
    // 原生模块缺失时明确降级：渐隐染色，不声称这是背景模糊。
    <View style={styles.fill}>
      <View style={[styles.opaque, styles.fallback, { backgroundColor: theme.color.bg }]} />
      {Array.from({ length: MASK_STEPS }, (_, i) => (
        <View key={i} style={{ height: HEADER_FADE_HEIGHT / MASK_STEPS, backgroundColor: theme.color.bg, opacity: 0.94 * headerMaskAlpha(i) }} />
      ))}
    </View>
  );
  return (
    <Animated.View
      testID="header-backdrop"
      // 只拦截已经显现的模糊区；未滚动时不挡住下面的大标题与列表。
      // 导航按钮是更上层的兄弟节点，不受这个背景层的命中范围影响。
      pointerEvents={scrolled ? 'auto' : 'none'}
      onStartShouldSetResponder={() => scrolled}
      style={[styles.frame, { height, opacity }]}
    >
      {content}
      {/* 用页面背景色统一页头底色，避免白色任务卡片把模糊区染成独立白条。 */}
      <View
        testID="header-background-tint"
        pointerEvents="none"
        style={[styles.fill, { opacity: HEADER_TINT_OPACITY }]}
      >
        <View style={{ flex: 1, backgroundColor: theme.color.bg }} />
        <Image source={FADE_IMAGE} resizeMode="stretch"
          style={[styles.fade, { height: fadeHeight, tintColor: theme.color.bg }]} />
      </View>
      {theme.accent !== 'ink' ? (
        <Image testID="header-accent-shadow" source={FADE_IMAGE} resizeMode="stretch"
          style={[styles.shadow, { height: topInset + 24, tintColor: theme.color.primary }]} />
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: 0, right: 0, top: 0 },
  fill: { ...StyleSheet.absoluteFillObject },
  opaque: { flex: 1, backgroundColor: '#000' },
  fallback: { opacity: 0.94 },
  fade: { width: '100%', height: HEADER_FADE_HEIGHT },
  shadow: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0.18 },
});
