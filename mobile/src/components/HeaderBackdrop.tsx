/**
 * [INPUT]: 页面底色、主题色、滚动量，以及底部输入区的原生背景采样。
 * [OUTPUT]: 顶部使用干净的底色渐隐与独立主题渐变；底部保留真实模糊与连续蒙版。
 * [POS]: AppNav / ScreenNav 与浮动输入区的共用背景层，不影响标题与布局。
 * [PROTOCOL]: 顶部不采样正文，避免密集文字在渐变中形成灰影；底部只反转 alpha
 * 蒙版，不翻转内容。鸿蒙背景采样由本仓 headerblur 副本提供；原生模块不可用时
 * 降级为页面底色。采样窗口不能移出屏幕，避免屏幕外黑底被卷入。
 */
import React, { useContext, useEffect, useState } from 'react';
import {
  Animated,
  Image,
  Platform,
  StyleSheet,
  UIManager,
  View,
  type ViewProps,
} from 'react-native';
import { AndroidBackgroundBlur } from '../ui/android-background-blur';
import { useTheme } from '../ui/ThemeProvider';
import { HeaderEffectsContext } from '../ui/header-effects';

export const HEADER_FADE_HEIGHT = 64;
const MASK_STEPS = 64;
const FADE_IMAGE = require('../assets/header-fade.png');

/** Bottom input backdrops retain a translucent page-color tint over native blur. */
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
 * @param titleLineHeight 大标题行高（`theme.typography.display.lineHeight`）
 */
export function headerFadeTopOffset(
  gap: number,
  titleLineHeight: number,
): number {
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
    if (
      !has(Platform.OS === 'android' ? 'AndroidBlurView' : 'BlurView') ||
      !has('RNCMaskedView')
    ) {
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

/** Shared top/bottom backdrop; reverse only its alpha mask, never the sampled content. */
export function HeaderBackdrop({
  scrollY,
  topInset,
  navHeight,
  fadeTopOffset = 0,
  fadeHeight = HEADER_FADE_HEIGHT,
  sourceNativeID,
  edge = 'top',
  BottomFrame = View,
}: {
  scrollY?: Animated.Value;
  topInset: number;
  navHeight: number;
  fadeTopOffset?: number;
  fadeHeight?: number;
  sourceNativeID?: string;
  /** Bottom composers use a static backdrop fading in from its top edge. */
  edge?: 'top' | 'bottom';
  /** Let the composer own its bottom backdrop's layout animation. */
  BottomFrame?: React.ComponentType<ViewProps>;
}): React.JSX.Element | null {
  const theme = useTheme();
  const effectsAllowed = useContext(HeaderEffectsContext);
  const [scrolled, setScrolled] = useState(false);
  const bottom = edge === 'bottom';
  useEffect(() => {
    if (!scrollY) return;
    const id = scrollY.addListener(({ value }) => setScrolled(value > 0));
    return () => scrollY.removeListener(id);
  }, [scrollY]);
  // Theme tint belongs to the page, independently of the scroll-driven blur.
  const accent = !bottom ? (
    <View
      testID="header-accent-backdrop"
      pointerEvents="none"
      style={[styles.shadow, { height: topInset + 24 }]}
    >
      <Image
        testID="header-accent-shadow"
        source={FADE_IMAGE}
        resizeMode="stretch"
        style={[
          styles.fade,
          { height: topInset + 24, tintColor: theme.color.primary },
        ]}
      />
    </View>
  ) : null;
  if (!scrollY && !bottom) return accent;
  const native = bottom ? nativeLayers() : null;
  const visible = bottom || scrolled;
  const opacity = bottom
    ? 1
    : scrollY!.interpolate({
        inputRange: [0, 8, 28],
        outputRange: [0, 0.5, 1],
        extrapolate: 'clamp',
      });
  const height = topInset + navHeight + fadeTopOffset + fadeHeight;
  const fade = (
    <Image
      source={FADE_IMAGE}
      resizeMode="stretch"
      style={[styles.fade, { height: fadeHeight }, bottom && styles.reverse]}
    />
  );
  const opaque = <View style={styles.opaque} />;
  const mask = (
    <View style={styles.fill} collapsable={false}>
      {bottom ? fade : opaque}
      {bottom ? opaque : fade}
    </View>
  );
  const fallbackOpaque = (
    <View
      style={[
        styles.opaque,
        styles.fallback,
        { backgroundColor: theme.color.bg },
      ]}
    />
  );
  // A clean page-color fade keeps dense text from smearing into the header.
  const content = !bottom ? null : effectsAllowed &&
    visible &&
    AndroidHeaderBlur ? (
    <AndroidHeaderBlur
      style={styles.fill}
      sourceNativeID={sourceNativeID}
      fadeHeight={fadeHeight}
      fadeFromTop={bottom}
    />
  ) : native && effectsAllowed && visible ? (
    <native.Mask
      style={styles.fill}
      maskElement={mask}
      androidRenderingMode="hardware"
    >
      <native.Blur
        style={styles.fill}
        blurType={theme.mode === 'dark' ? 'dark' : 'light'}
        blurAmount={12}
        {...(Platform.OS === 'android'
          ? { blurRadius: 10, overlayColor: 'transparent' }
          : {})}
      />
    </native.Mask>
  ) : (
    <View style={styles.fill}>
      {!bottom ? fallbackOpaque : null}
      {Array.from({ length: MASK_STEPS }, (_, i) => (
        <View
          key={i}
          style={{
            height: fadeHeight / MASK_STEPS,
            backgroundColor: theme.color.bg,
            opacity: 0.94 * headerMaskAlpha(bottom ? MASK_STEPS - 1 - i : i),
          }}
        />
      ))}
      {bottom ? fallbackOpaque : null}
    </View>
  );
  const tintOpaque = (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }} />
  );
  const tintFade = (
    <Image
      source={FADE_IMAGE}
      resizeMode="stretch"
      style={[
        styles.fade,
        { height: fadeHeight, tintColor: theme.color.bg },
        bottom && styles.reverse,
      ]}
    />
  );
  const background = (
    <>
      {content}
      <View
        testID={bottom ? 'composer-background-tint' : 'header-background-tint'}
        pointerEvents="none"
        style={[styles.fill, bottom && styles.bottomTint]}
      >
        {bottom ? tintFade : tintOpaque}
        {bottom ? tintOpaque : tintFade}
      </View>
    </>
  );
  if (bottom) {
    return (
      <BottomFrame
        testID="composer-backdrop"
        pointerEvents="none"
        onStartShouldSetResponder={() => false}
        style={[styles.frameBottom, { height }]}
      >
        {background}
      </BottomFrame>
    );
  }
  return (
    <>
      <Animated.View
        testID="header-backdrop"
        pointerEvents={scrolled ? 'auto' : 'none'}
        onStartShouldSetResponder={() => scrolled}
        style={[styles.frame, { height, opacity }]}
      >
        {background}
      </Animated.View>
      {accent}
    </>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: 0, right: 0, top: 0 },
  frameBottom: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  reverse: { transform: [{ scaleY: -1 }] },
  fill: { ...StyleSheet.absoluteFillObject },
  opaque: { flex: 1, backgroundColor: '#000' },
  fallback: { opacity: 0.94 },
  bottomTint: { opacity: HEADER_TINT_OPACITY },
  fade: { width: '100%', height: HEADER_FADE_HEIGHT },
  // Image supplies the asset's intrinsic 4px width; left/right alone cannot stretch it.
  shadow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    width: '100%',
    opacity: 0.18,
  },
});
