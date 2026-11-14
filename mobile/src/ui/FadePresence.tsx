/**
 * [INPUT]: Visibility, children, and the shared reduced-motion preference.
 * [OUTPUT]: Keeps the last visible content mounted long enough to fade out.
 * [POS]: Floating chat controls; layout stays unchanged while opacity animates.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { useMotionReduced } from './motion';

/** 与胶囊出现的节奏一致：够快，不会被当成页面卡顿。 */
export const FADE_PRESENCE_MS = 160;

export function FadePresence({
  visible,
  children,
  style,
  pointerEvents = 'auto',
  testID,
}: {
  visible: boolean;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: ViewProps['pointerEvents'];
  testID?: string;
}) {
  const reduced = useMotionReduced();
  const opacity = useRef(new Animated.Value(0)).current;
  const lastChildren = useRef<React.ReactNode>(null);
  const [mounted, setMounted] = useState(visible);

  if (visible && children !== null) lastChildren.current = children;
  const content = visible ? children : lastChildren.current;

  useEffect(() => {
    if (visible) setMounted(true);
    if (reduced) {
      opacity.stopAnimation();
      opacity.setValue(visible ? 1 : 0);
      if (!visible) setMounted(false);
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: visible ? 1 : 0,
      duration: FADE_PRESENCE_MS,
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => animation.stop();
  }, [opacity, reduced, visible]);

  if (!mounted) return null;
  return (
    <Animated.View
      testID={testID}
      // Android 下先合成整块再降 alpha；否则胶囊的 elevation 阴影会单独
      // 以黑色参与绘制，淡出时会先看到一块黑影。
      needsOffscreenAlphaCompositing
      pointerEvents={visible ? pointerEvents : 'none'}
      style={[style, { opacity }]}
    >
      {content}
    </Animated.View>
  );
}
