/**
 * [INPUT]: 页面底色、主题色、滚动量，以及底部输入区的原生背景采样。
 * [OUTPUT]: 顶部使用底色／同位置背景图渐隐与独立主题渐变；底部保留真实模糊与连续蒙版。
 * [POS]: AppNav / ScreenNav 与浮动输入区的共用背景层，不影响标题与布局。
 * [PROTOCOL]: 顶部不采样正文，避免密集文字在渐变中形成灰影；底部只反转 alpha
 * 蒙版，不翻转内容。鸿蒙背景采样由本仓 headerblur 副本提供；原生模块不可用时
 * 降级为页面底色。采样窗口不能移出屏幕，避免屏幕外黑底被卷入。
 */
import React, { useContext, useEffect, useId, useState } from 'react';
import {
  Animated,
  Platform,
  StyleSheet,
  UIManager,
  View,
  type ViewProps,
} from 'react-native';
import Svg, {
  Defs,
  G,
  Image as SvgImage,
  LinearGradient,
  Mask,
  Rect,
  Stop,
} from 'react-native-svg';
import type { ConversationBackgroundSource } from './ConversationBackground';
import { AndroidBackgroundBlur } from '../ui/android-background-blur';
import { useTheme } from '../ui/ThemeProvider';
import { HeaderEffectsContext } from '../ui/header-effects';

export const HEADER_FADE_HEIGHT = 64;
const MASK_STEPS = 64;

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

/** Explicit color/alpha stops avoid Android rendering a black PNG before image tint is applied. */
const ThemeFade = React.memo(function ThemeFadeContent({
  color,
  height,
  reverse = false,
  testID,
}: {
  color: string;
  height: number;
  reverse?: boolean;
  testID?: string;
}) {
  const id = `page-fade-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <Svg
      testID={testID}
      pointerEvents="none"
      width="100%"
      height={height}
      style={[styles.fade, { height }]}
    >
      <Defs>
        <LinearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          {Array.from({ length: MASK_STEPS }, (_, index) => (
            <Stop
              key={index}
              offset={index / (MASK_STEPS - 1)}
              stopColor={color}
              stopOpacity={headerMaskAlpha(
                reverse ? MASK_STEPS - 1 - index : index,
              )}
            />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
});

/**
 * Repaint only the stationary wallpaper, so scrolling text stays behind the header.
 *
 * memo：这张 SVG 有 64 段渐变停靠点 + 蒙版，父层因为滚动量、流式分片重渲染时
 * 只要背景和高度没变就不该重画——重画的代价直接体现在键盘弹起、正文滚动时。
 */
const WallpaperBackdrop = React.memo(function WallpaperBackdropContent({
  source,
  height,
  fadeHeight,
  color,
}: {
  source: ConversationBackgroundSource;
  height: number;
  fadeHeight: number;
  color: string;
}) {
  const id = `wallpaper-mask-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const fadeTop = Math.max(0, height - fadeHeight);
  return (
    <Svg testID="header-wallpaper-backdrop" width="100%" height={height}>
      <Defs>
        <LinearGradient
          id={`${id}-fade`}
          x1="0"
          y1={fadeTop}
          x2="0"
          y2={height}
          gradientUnits="userSpaceOnUse"
        >
          {Array.from({ length: MASK_STEPS }, (_, index) => (
            <Stop
              key={index}
              offset={index / (MASK_STEPS - 1)}
              stopColor="#fff"
              stopOpacity={headerMaskAlpha(index)}
            />
          ))}
        </LinearGradient>
        <Mask
          id={id}
          x={0}
          y={0}
          width={source.width}
          height={height}
          maskUnits="userSpaceOnUse"
        >
          <Rect
            width={source.width}
            height={height}
            fill={`url(#${id}-fade)`}
          />
        </Mask>
      </Defs>
      <G mask={`url(#${id})`}>
        <Rect width={source.width} height={height} fill={color} />
        <SvgImage
          href={{ uri: source.uri }}
          x={0}
          y={0}
          width={source.width}
          height={source.height}
          preserveAspectRatio="xMidYMid slice"
          opacity={source.opacity}
        />
      </G>
    </Svg>
  );
});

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
  backgroundSource,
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
  backgroundSource?: ConversationBackgroundSource;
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
      <ThemeFade
        testID="header-accent-shadow"
        color={theme.color.primary}
        height={topInset + 24}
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
  const fade = <ThemeFade color="#000" height={fadeHeight} reverse={bottom} />;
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
    <View style={[styles.tintOpaque, { backgroundColor: theme.color.bg }]} />
  );
  const tintFade = (
    <ThemeFade
      testID={bottom ? 'composer-color-fade' : 'header-color-fade'}
      color={theme.color.bg}
      height={fadeHeight}
      reverse={bottom}
    />
  );
  const background =
    !bottom && backgroundSource ? (
      <WallpaperBackdrop
        source={backgroundSource}
        height={height}
        fadeHeight={fadeHeight}
        color={theme.color.bg}
      />
    ) : (
      <>
        {content}
        <View
          testID={
            bottom ? 'composer-background-tint' : 'header-background-tint'
          }
          pointerEvents="none"
          style={[styles.fill, bottom && styles.bottomTint]}
        >
          {bottom ? tintFade : tintOpaque}
          {bottom ? tintOpaque : tintFade}
        </View>
      </>
    );

  /*
    标题遮挡与视觉淡入拆开：

    页面底色/壁纸这一层始终不透明，负责遮住已滚到标题下方的正文；
    模糊只在滚动后淡入。之前整层一起从 0 开始淡入，加载历史时原生列表
    先抬高了 offset，JS 还没收到滚动事件，就会出现正文穿透标题的几帧。
  */
  const occluder = backgroundSource ? (
    <WallpaperBackdrop
      source={backgroundSource}
      height={height}
      fadeHeight={fadeHeight}
      color={theme.color.bg}
    />
  ) : (
    <View testID="header-background-tint" style={styles.fill} pointerEvents="none">
      {tintOpaque}
      {tintFade}
    </View>
  );
  const blurLayer =
    !bottom && native && effectsAllowed ? (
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
    ) : null;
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
      <View
        testID="header-backdrop"
        pointerEvents={scrolled ? 'auto' : 'none'}
        onStartShouldSetResponder={() => scrolled}
        style={[styles.frame, { height }]}
      >
        {occluder}
        {blurLayer ? (
          <Animated.View
            testID="header-blur-fade"
            style={[styles.fill, { opacity }]}
            pointerEvents="none"
          >
            {blurLayer}
          </Animated.View>
        ) : null}
      </View>
      {accent}
    </>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: 0, right: 0, top: 0 },
  frameBottom: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  fill: { ...StyleSheet.absoluteFillObject },
  fade: { width: '100%' },
  opaque: { flex: 1, backgroundColor: '#000' },
  tintOpaque: { flex: 1 },
  fallback: { opacity: 0.94 },
  bottomTint: { opacity: HEADER_TINT_OPACITY },
  shadow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    width: '100%',
    opacity: 0.18,
  },
});
