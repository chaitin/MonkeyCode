/**
 * [INPUT]: 依赖 RN 的 Animated / Modal / Pressable 与主题 token。
 * [OUTPUT]: 底部弹层的统一动画壳：遮罩原地淡入、面板从屏底滑上来，关闭走同一条曲线退回。
 * [POS]: 设备切换、添加服务器等所有「贴着屏幕底部的弹层」共用这一层；
 *        调用方只管内容，不再各自拼 Modal + animationType。
 * [PROTOCOL]: 不要用 Modal 自带的 animationType="slide"：它会把遮罩和面板
 *             作为一整块往上推，背景看起来像被「揭开」而不是「变暗」。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { useStyles } from '../ui/ThemeProvider';

/** 遮罩淡入时长。比面板短：面板还在往上滑时，背景已经铺好。 */
export const BACKDROP_MS = 180;
/** 面板上滑时长。 */
export const SHEET_MS = 280;

export interface BottomSheetProps {
  visible: boolean;
  /** 退场动画结束后调用；调用方在这里真正卸载 Modal */
  onClose(): void;
  /** 点遮罩是否关闭，默认是 */
  dismissOnBackdrop?: boolean;
  /** 遮罩的无障碍标签，例如「关闭切换设备」 */
  backdropLabel?: string;
  backdropTestID?: string;
  sheetTestID?: string;
  /**
   * 面板样式覆盖。
   *
   * 只开放非布局的部分（底色、圆角、最大高度等）：面板的定位与滑入位移由
   * 这一层负责，调用方改 margin/bottom 会把动画起点算错。
   */
  sheetStyle?: ViewStyle | ViewStyle[];
  /** 面板内容区的外层样式（内边距等） */
  contentStyle?: ViewStyle;
  /**
   * 面板内容。传函数时拿到 `close`：面板内部的关闭按钮要走同一条退场动画，
   * 直接调 onClose 会让 Modal 立刻消失、跳过动画。
   */
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
}

/**
 * 底部弹层。
 *
 * 两条动画分开跑（遮罩 opacity、面板 translateY），比 Modal 的 slide 多一层
 * 好处：关闭时也能反向播完再卸载，而不是「啪」地消失。
 *
 * 面板的滑入位移用实测高度：先滑就只能猜一个值，会先弹一下再落回正确位置。
 */
export function BottomSheet({
  visible,
  onClose,
  dismissOnBackdrop = true,
  backdropLabel,
  backdropTestID,
  sheetTestID,
  sheetStyle,
  contentStyle,
  children,
}: BottomSheetProps): React.JSX.Element {
  const motionReduced = useMotionReduced();
  const styles = useStyles(makeStyles);
  const backdropAnim = useRef(new Animated.Value(0)).current;
  const sheetAnim = useRef(new Animated.Value(0)).current;
  const [sheetHeight, setSheetHeight] = useState(0);
  const closing = useRef(false);
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;

  /*
    每次重新显示都要重置。

    卸载型用法（visible 一直是 true，靠 onClose 卸载）不会走到这里；
    但复用同一个 Modal 实例时，上一次关闭留下的 0 会让面板直接停在屏外。
  */
  useEffect(() => {
    if (!visible) return;
    closing.current = false;
    backdropAnim.setValue(0);
    sheetAnim.setValue(0);
  }, [backdropAnim, sheetAnim, visible]);

  useEffect(() => {
    if (!visible || sheetHeight === 0) return;
    if (motionReduced) {
      backdropAnim.stopAnimation();
      sheetAnim.stopAnimation();
      backdropAnim.setValue(closing.current ? 0 : 1);
      sheetAnim.setValue(closing.current ? 0 : 1);
      if (closing.current) closeCallback.current();
      return;
    }
    if (closing.current) return;
    const animation = Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 1,
        duration: BACKDROP_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(sheetAnim, {
        toValue: 1,
        duration: SHEET_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [backdropAnim, motionReduced, sheetAnim, sheetHeight, visible]);

  /** 关闭：同一条曲线退回，退完再通知父级卸载。 */
  const requestClose = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (motionReduced) {
      backdropAnim.stopAnimation();
      sheetAnim.stopAnimation();
      backdropAnim.setValue(0);
      sheetAnim.setValue(0);
      onClose();
      return;
    }
    Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 0,
        duration: BACKDROP_MS,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(sheetAnim, {
        toValue: 0,
        duration: SHEET_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) onClose();
    });
  }, [backdropAnim, motionReduced, onClose, sheetAnim]);

  return (
    <Modal
      transparent
      visible={visible}
      animationType="none"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      {/*
        遮罩与面板同级，遮罩不吃面板内的触摸：
        点面板里的行不该被遮罩抢走（HeaderMenu 同一处踩过）。
      */}
      <View style={styles.root}>
        <Animated.View style={[styles.backdrop, { opacity: backdropAnim }]}>
          <HapticPressable
            style={StyleSheet.absoluteFill}
            testID={backdropTestID}
            accessibilityLabel={backdropLabel}
            onPress={dismissOnBackdrop ? requestClose : undefined}
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.sheet,
            sheetStyle,
            {
              transform: [
                {
                  translateY: sheetAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [sheetHeight || 600, 0],
                  }),
                },
              ],
            },
          ]}
          onLayout={event => {
            const height = event.nativeEvent.layout.height;
            if (height > 0 && height !== sheetHeight) setSheetHeight(height);
          }}
          testID={sheetTestID}
        >
          <View style={[styles.content, contentStyle]}>
            {typeof children === 'function' ? children(requestClose) : children}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1, justifyContent: 'flex-end' },
    backdrop: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0,0,0,0.62)',
    },
    sheet: {
      borderTopLeftRadius: theme.radius.card,
      borderTopRightRadius: theme.radius.card,
      borderTopWidth: 0,
      borderTopColor: theme.color.borderStrong,
      backgroundColor: theme.color.bgSubtle,
      overflow: 'hidden',
    },
    /*
      内容必须能收缩。

      面板靠 maxHeight 限高，但内容外层的 View 默认按内容撑开：
      列表一长，超出面板的那部分会被 `overflow: hidden` 裁掉，
      里面的 ScrollView 反而没有可滚的范围——表现就是最后一行被面板底边
      齐刷刷切掉，下面的底部留白永远滚不出来。
    */
    content: { flexShrink: 1 },
  });

export default BottomSheet;
