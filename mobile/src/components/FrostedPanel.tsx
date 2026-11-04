/**
 * [INPUT]: 依赖主题 token 与 ui/native-blur 探测到的原生 BlurView。
 * [OUTPUT]: 圆角磨砂面板：背后内容真实模糊 + 一层半透明染色，供底部浮动控件使用。
 * [POS]: 底部 dock 与多选编辑条共同的背景实现；替代纯色半透明玻璃。
 * [PROTOCOL]:
 *   1. **层序不能反**：原生模糊采样的是「已经绘制好的背后像素」，
 *      模糊层必须在染色层之下、内容之上。把染色放在模糊层下面，
 *      糊到的就是染色自己（等于没糊），这也是页头那边同一条约束。
 *   2. **裁剪与阴影分层**：阴影留在外层，圆角裁剪放在内层（overflow hidden）。
 *      Android 上同一个节点既有 elevation 又有 overflow hidden 时，
 *      阴影会被裁剪吃掉，胶囊就变成一张贴纸。
 *   3. **降级要诚实**：原生模块缺失时只画染色层，不加任何「模糊」字样的说明。
 *      鸿蒙缺 PackageProvider 里的 BlurPackage 时走的就是这条分支。
 *   4. 染色保留原 dockGlass 的 alpha：模糊让底下内容变成色块，
 *      文字对比度仍由染色保证，两者缺一不可。
 */

import React, { useContext } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ui/ThemeProvider';
import { nativeBlur } from '../ui/native-blur';
import { HeaderEffectsContext } from '../ui/header-effects';

/** 胶囊与多选条共用的阴影参数；改一处两端同时生效。 */
const SHADOW: ViewStyle = {
  shadowColor: '#000',
  shadowOpacity: 0.3,
  shadowRadius: 24,
  shadowOffset: { width: 0, height: 10 },
  elevation: 12,
};

export interface FrostedPanelProps {
  children?: React.ReactNode;
  /** 圆角半径：胶囊传 radius.pill，圆形按钮传自身高度的一半 */
  radius: number;
  /** 染色层颜色（半透明）；模糊之上再压一层，保证文字对比度 */
  tint: string;
  borderColor?: string;
  /** 外层布局样式（flexDirection / height / padding / gap 等） */
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** 关掉真实模糊，只留半透明色（测试与低端机兜底用） */
  disableBlur?: boolean;
}

export function FrostedPanel({
  children,
  radius,
  tint,
  borderColor,
  style,
  testID,
  disableBlur = false,
}: FrostedPanelProps): React.JSX.Element {
  const theme = useTheme();
  // 与页头共用保护：失焦或原生转场期间不采样整个窗口中的新旧页面。
  // 染色、阴影和交互内容保持挂载，不影响切屏动画。
  const effectsAllowed = useContext(HeaderEffectsContext);
  const BlurComponent = disableBlur || !effectsAllowed ? null : nativeBlur();

  return (
    <View
      testID={testID}
      style={[SHADOW, styles.base, { borderRadius: radius }, style]}
    >
      {/*
        背景层：绝对铺满、不参与布局、不接收点击。
        它排在 children 之前，因此会画在内容下面。
      */}
      <View
        pointerEvents="none"
        style={[
          styles.clip,
          {
            borderRadius: radius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: borderColor ?? theme.color.borderStrong,
          },
        ]}
      >
        {BlurComponent ? (
          <BlurComponent
            // 圆角也传给原生组件本身：鸿蒙的背景模糊跟着节点 borderRadius 裁剪，
            // 只靠父级 overflow hidden 时，模糊层可能溢出圆角（真机可见直角）。
            style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
            // 与页头同一套取值：暗色用 dark 材质，否则浅色材质
            blurType={theme.mode === 'dark' ? 'dark' : 'light'}
            blurAmount={16}
          />
        ) : null}
        <View
          testID={testID ? `${testID}-tint` : undefined}
          style={[styles.fill, { backgroundColor: tint }]}
        />
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { position: 'relative' },
  clip: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  fill: StyleSheet.absoluteFillObject,
});

/** 静态取值，供没有 ThemeProvider 的测试直接引用 */
export const frostedShadow = SHADOW;

export default FrostedPanel;
