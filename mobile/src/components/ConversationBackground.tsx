/**
 * [INPUT]: 本机偏好里的对话背景图与透明度、物理屏幕尺寸。
 * [OUTPUT]: 稳定的背景几何（首帧即可用、开合键盘不变）、顶栏复刻同一处裁切用的 source，以及按该尺寸绘制的背景图层。
 * [POS]: 对话背景的唯一几何来源；对话页与新对话页共用同一份口径，顶栏背景采样靠它复刻同一张裁切。
 * [PROTOCOL]: 几何只取物理屏幕（Dimensions.screen），不取页面布局、也不取 Dimensions.window：
 *             布局高度会被输入法压矮（Android adjustResize / 原生页面逐帧让位），
 *             而且对话页与新对话页的父容器不同，同一个开关会在两页画出不同大小的图；
 *             window 同样随输入法变化。图层按该尺寸绘制、父层只裁切。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Dimensions, Image, View, StyleSheet } from 'react-native';
import { useUI } from '../store/ui';
import { OEM } from '../oem';

const brandBackground = OEM?.background ? Image.resolveAssetSource(require('@oem/conversation-background')) : null;

export type ConversationBackgroundSource = {
  uri: string;
  width: number;
  height: number;
  opacity: number;
  blur?: number;
};

type Size = { width: number; height: number };

/**
 * 背景几何：优先物理屏幕，屏幕尺寸还没就绪时退回窗口尺寸。
 *
 * 屏幕尺寸只在旋转、折叠、分屏这类真实变化时更新，键盘开合不影响它——
 * 这正是「输入法弹出时背景不缩放」与「两页背景一致」的共同前提。
 */
export function backgroundGeometry(
  screen: Size | undefined,
  window: Size | undefined,
): Size {
  if (screen && screen.width > 0 && screen.height > 0) {
    return { width: screen.width, height: screen.height };
  }
  if (window && window.width > 0 && window.height > 0) {
    return { width: window.width, height: window.height };
  }
  return { width: 0, height: 0 };
}

function currentGeometry(): Size {
  return backgroundGeometry(
    Dimensions.get('screen'),
    Dimensions.get('window'),
  );
}

export function useConversationBackground() {
  const { chatBackground, chatBackgroundOpacity } = useUI();
  const [size, setSize] = useState<Size>(currentGeometry);
  /*
    只跟尺寸变化事件走（旋转、折叠、分屏）。

    刻意不订阅 onLayout：页面布局会被输入法压矮，而两个页面的父容器并不相同
    （对话页是消息区，新对话页是原生页面根），按布局取几何会让同一张背景
    在开合键盘时缩放、在两页之间大小不一致。
  */
  useEffect(() => {
    const subscription = Dimensions.addEventListener(
      'change',
      ({ screen, window }) => {
        const next = backgroundGeometry(screen, window);
        setSize(previous =>
          previous.width === next.width && previous.height === next.height
            ? previous
            : next,
        );
      },
    );
    return () => subscription.remove();
  }, []);
  /*
    只在背景或冻结尺寸变化时重建 source：对话页每次流式分片都会重渲染，
    source 每次换新对象的话，顶栏那张 64 段渐变的 SVG 也会跟着重画。
  */
  const background = useMemo<ConversationBackgroundSource | undefined>(
    () =>
      chatBackground && OEM?.allowUserBackground !== false
        ? {
            uri: chatBackground,
            width: size.width,
            height: size.height,
            opacity: chatBackgroundOpacity,
          }
        : brandBackground && OEM?.background
          ? { uri: brandBackground.uri, ...size, opacity: OEM.background.opacity / 100, blur: OEM.background.blur }
          : undefined,
    [chatBackground, chatBackgroundOpacity, size],
  );
  return { background };
}

/**
 * 按冻结的几何尺寸铺背景图，父层只负责裁切。
 *
 * 用显式宽高而不是 absoluteFill：父层变矮（键盘弹出、页面裁剪）时这里只多裁掉
 * 一部分，图片本身不重新缩放，也就不会每次开合键盘都重算一次整图。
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
          blurRadius={source.blur}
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
