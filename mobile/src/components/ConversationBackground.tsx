/**
 * [INPUT]: 本机偏好里的对话背景图与透明度、页面实际宽高（宽 + 不被键盘压矮的完整高度）。
 * [OUTPUT]: 稳定的背景几何（首帧即可用、开合键盘时不重算）、顶栏复刻同一处裁切用的 source，以及按冻结尺寸绘制的背景图层。
 * [POS]: 对话背景的唯一几何来源；顶栏背景采样靠它复刻同一张裁切。
 * [PROTOCOL]: Android 用 adjustResize，键盘弹出只压矮可视区。背景几何必须与键盘无关：
 *             宽不变时高度只增不减，图层按冻结尺寸绘制、超出部分裁掉，不开合一次就重裁整张图。
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  Dimensions,
  Image,
  View,
  StyleSheet,
  type LayoutChangeEvent,
} from 'react-native';
import { useUI } from '../store/ui';

export type ConversationBackgroundSource = {
  uri: string;
  width: number;
  height: number;
  opacity: number;
};

/**
 * 首帧兜底尺寸。
 *
 * 这里刻意用一次性的 `Dimensions.get` 而不是 `useWindowDimensions`：
 * 后者会在键盘弹出把窗口压矮时触发重渲染，而背景几何恰恰不能被键盘影响。
 * 首帧之后一律以 `onLayout` 的冻结尺寸为准。
 */
function initialSize(): { width: number; height: number } {
  const { width, height } = Dimensions.get('window');
  return width > 0 && height > 0 ? { width, height } : { width: 0, height: 0 };
}

export function useConversationBackground() {
  const { chatBackground, chatBackgroundOpacity } = useUI();
  const [size, setSize] = useState(initialSize);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width <= 0 || height <= 0) return;
    setSize(previous => {
      /*
        键盘弹出（Android adjustResize）会把可视区压矮，收起又长回来。
        高度跟着变的话，每次开合都要重算背景几何、重裁整张图，还会带着
        整个对话页重渲染——真机上就是输入法一弹就卡。
        宽不变时高度只增不减：只有真正比上次更高（首次布局、旋转）才更新，
        其余情况返回同一个对象，React 直接跳过后续渲染。
      */
      if (previous.width !== width) return { width, height };
      return height > previous.height ? { width, height } : previous;
    });
  }, []);
  /*
    只在背景或冻结尺寸变化时重建 source：对话页每次流式分片都会重渲染，
    source 每次换新对象的话，顶栏那张 64 段渐变的 SVG 也会跟着重画。
  */
  const background = useMemo<ConversationBackgroundSource | undefined>(
    () =>
      chatBackground
        ? {
            uri: chatBackground,
            width: size.width,
            height: size.height,
            opacity: chatBackgroundOpacity,
          }
        : undefined,
    [chatBackground, chatBackgroundOpacity, size],
  );
  return { background, onLayout };
}

/**
 * 按冻结的几何尺寸铺背景图，父层只负责裁切。
 *
 * 用显式宽高而不是 absoluteFill：键盘弹出时父层变矮，这里只多裁掉底部，
 * 图片本身不重新缩放，也就不会每次开合键盘都重算一次整图。
 * 尺寸与顶栏背景采样共用同一份 source，两处裁切始终对齐。
 *
 * memo 是必要的：对话页每来一个流式分片都会重建整棵树，
 * 背景没变就不该陪着重画。
 */
export const ConversationBackground = React.memo(
  function ConversationBackgroundContent({
    source,
  }: {
    source?: ConversationBackgroundSource;
  }) {
    if (!source) return null;
    const frame = {
      width: source.width,
      height: source.height,
      opacity: source.opacity,
    };
    return (
      <View pointerEvents="none" style={styles.clip}>
        <Image
          testID="conversation-background"
          source={{ uri: source.uri }}
          resizeMode="cover"
          style={frame}
        />
      </View>
    );
  },
);

const styles = StyleSheet.create({
  // 父层吸收尺寸变化，图层本身保持冻结尺寸
  clip: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
});
