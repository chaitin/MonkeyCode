/** Native port of desktop shared/ui/activity.css: nine dots, clockwise 864ms pulse. */
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useMotionReduced } from '../ui/motion';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

const ORDER = [0, 1, 2, 7, -1, 3, 6, 5, 4];

function Dot({
  index,
  animate,
  active,
  reduced,
  color,
}: {
  index: number;
  animate: boolean;
  active: boolean;
  reduced: boolean;
  color: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const hole = index === 4;
  const opacity = useSharedValue(
    !active ? 0.45 : hole ? 0.07 : reduced ? 0.55 : 0.15,
  );
  useEffect(() => {
    cancelAnimation(opacity);
    opacity.value = !active ? 0.45 : hole ? 0.07 : reduced ? 0.55 : 0.15;
    if (animate && !hole) {
      const easing = Easing.bezier(0.77, 0, 0.175, 1);
      opacity.value = withDelay(
        ORDER[index] * 108,
        withRepeat(
          withSequence(
            withTiming(1, { duration: 155.52, easing }),
            withTiming(1, { duration: 207.36 }),
            withTiming(0.15, { duration: 172.8, easing }),
            withTiming(0.15, { duration: 328.32 }),
          ),
          -1,
          false,
        ),
      );
    }
    return () => cancelAnimation(opacity);
  }, [active, animate, hole, index, opacity, reduced]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      testID={`activity-glyph-dot-${index}`}
      style={[
        styles.dot,
        {
          left: (index % 3) * 5 * theme.scale,
          top: Math.floor(index / 3) * 5 * theme.scale,
          backgroundColor: color,
        },
        animated,
      ]}
    />
  );
}

export function ActivityGlyph({
  active = true,
  color,
}: {
  active?: boolean;
  color?: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const reduced = useMotionReduced();
  return (
    <View
      testID="activity-glyph"
      style={styles.grid}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {ORDER.map((_, index) => (
        <Dot
          key={index}
          index={index}
          active={active}
          animate={active && !reduced}
          reduced={reduced}
          color={
            color ?? (active ? theme.color.primary : theme.color.textMuted)
          }
        />
      ))}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    grid: { width: 14 * theme.scale, height: 14 * theme.scale, flexShrink: 0 },
    dot: {
      position: 'absolute',
      width: 4 * theme.scale,
      height: 4 * theme.scale,
      borderRadius: 2 * theme.scale,
    },
  });
