/**
 * [INPUT]: 依赖 ui/toast 的 setToastHost 与主题 token。
 * [OUTPUT]: 应用内轻提示：底部淡入淡出的一枚胶囊，1.5 秒后自动消失。
 * [POS]: 系统 toast 不可用时的兜底渲染；不参与页面布局，绝对定位浮在最上层。
 * [PROTOCOL]: 只做「一句话、无交互、自动消失」；需要选择的场景用 Alert。
 */

import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text } from 'react-native';

import { setToastHost } from '../ui/toast';
import { type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { useStyles } from '../ui/ThemeProvider';

/** 显示时长；与系统 toast 的 SHORT 一致。 */
const VISIBLE_MS = 1800;
const FADE_MS = 180;

/**
 * 兜底 toast 的宿主。
 *
 * 挂在 App 最外层、动画层之上：提示要盖住当前页，但不该跟着页面切换动。
 * 同一时刻只显示一条，新消息直接替换旧消息并重新计时。
 */
export function InAppToast(): React.JSX.Element | null {
  const motionReduced = useMotionReduced();
  const styles = useStyles(makeStyles);
  const [message, setMessage] = useState<string | null>(null);
  const anim = useRef(new Animated.Value(0)).current;
  const reduced = useRef(motionReduced);
  reduced.current = motionReduced;
  const targetOpacity = useRef(0);
  useEffect(() => {
    if (!motionReduced) return;
    anim.stopAnimation();
    anim.setValue(targetOpacity.current);
    if (!targetOpacity.current) setMessage(null);
  }, [anim, motionReduced]);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setToastHost(next => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setMessage(next);
      targetOpacity.current = 1;
      anim.stopAnimation();
      if (reduced.current) {
        anim.setValue(1);
      } else {
        Animated.timing(anim, {
          toValue: 1,
          duration: FADE_MS,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start();
      }

      hideTimer.current = setTimeout(() => {
        targetOpacity.current = 0;
        if (reduced.current) {
          anim.setValue(0);
          setMessage(null);
          return;
        }
        Animated.timing(anim, {
          toValue: 0,
          duration: FADE_MS,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished) setMessage(null);
        });
      }, VISIBLE_MS);
    });

    return () => {
      setToastHost(null);
      anim.stopAnimation();
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [anim]);

  if (message === null) return null;

  return (
    <Animated.View
      testID="in-app-toast"
      pointerEvents="none"
      style={[
        styles.root,
        {
          opacity: anim,
          transform: [
            {
              translateY: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [8, 0],
              }),
            },
          ],
        },
      ]}
    >
      <Text style={styles.text}>{message}</Text>
    </Animated.View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: {
      position: 'absolute',
      left: 0,
      right: 0,
      // 落在底部导航胶囊上方，避免盖住「新建任务」
      bottom: Platform.select({ android: 120, default: 140 }),
      alignItems: 'center',
    },
    text: {
      maxWidth: '78%',
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm + 2,
      borderRadius: theme.radius.pill,
      overflow: 'hidden',
      // 与系统 toast 观感对齐：深色半透明胶囊 + 白字
      backgroundColor: 'rgba(23,23,23,0.92)',
      color: theme.color.onDark,
      ...theme.typography.description,
      textAlign: 'center',
    },
  });

export default InAppToast;
