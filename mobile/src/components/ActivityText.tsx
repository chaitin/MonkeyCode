/** React Bits inspired soft text emphasis, implemented with native Reanimated primitives. */
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useMotionReduced } from '../ui/motion';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export function ActivityText({
  text,
  active = true,
}: {
  text: string;
  active?: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const motionReduced = useMotionReduced();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (active && !motionReduced)
      opacity.value = withRepeat(
        withTiming(0.45, { duration: 1100, easing: Easing.inOut(Easing.quad) }),
        -1,
        true,
      );
    else opacity.value = 1;
    return () => cancelAnimation(opacity);
  }, [active, motionReduced, opacity]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      <Animated.View
        style={[styles.dot, { backgroundColor: theme.color.primary }, animated]}
      />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.gap,
    },
    dot: { width: 5, height: 5, borderRadius: 3 },
    text: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
