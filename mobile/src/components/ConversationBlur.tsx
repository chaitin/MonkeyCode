/** A live blur over the conversation; its amount follows the drawer on the UI thread. */
import React from 'react';
import {
  Platform,
  StyleSheet,
  UIManager,
  requireNativeComponent,
  type ViewProps,
} from 'react-native';
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';
import { AndroidBackgroundBlur } from '../ui/android-background-blur';
import { useTheme } from '../ui/ThemeProvider';

/** Normalized exponential ramp: 0 at rest, 10% of the native effect when open; preserve fractional values near zero. */
export function drawerBlurAmount(progress: number): number {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  return (10 * (Math.exp(3 * p) - 1)) / (Math.exp(3) - 1);
}

let cachedHost: React.ComponentType<any> | null | undefined;
function blurHost(): React.ComponentType<any> | null {
  if (cachedHost !== undefined) return cachedHost;
  try {
    if (Platform.OS === 'android') {
      cachedHost =
        AndroidBackgroundBlur &&
        UIManager.hasViewManagerConfig('MonkeyHeaderBlur')
          ? Animated.createAnimatedComponent(AndroidBackgroundBlur)
          : null;
    } else if (
      Platform.OS === 'ios' &&
      UIManager.hasViewManagerConfig('MonkeyConversationBlur')
    ) {
      const BlurView = requireNativeComponent<
        ViewProps & { intensity?: number; dark?: boolean }
      >('MonkeyConversationBlur');
      cachedHost = Animated.createAnimatedComponent(BlurView);
    } else cachedHost = null;
  } catch {
    cachedHost = null;
  }
  return cachedHost;
}

export function ConversationBlur({
  progress,
  sourceNativeID,
}: {
  progress: SharedValue<number>;
  sourceNativeID: string;
}) {
  const theme = useTheme();
  const Host = blurHost();
  const android = Platform.OS === 'android';
  const animatedProps = useAnimatedProps<{
    blurRadius?: number;
    intensity?: number;
  }>(() => {
    const amount = drawerBlurAmount(progress.value);
    return android
      ? { blurRadius: Math.max(0.1, amount) }
      : { intensity: amount / 100 };
  });
  const visibility = useAnimatedStyle(() => ({
    opacity: progress.value <= 0 ? 0 : 1,
  }));
  if (!Host) return null;
  return (
    <Animated.View
      testID="conversation-blur-visibility"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, visibility]}
    >
      <Host
        testID="conversation-surface-blur"
        pointerEvents="none"
        accessible={false}
        style={StyleSheet.absoluteFill}
        animatedProps={animatedProps}
        {...(android
          ? { fade: false, sourceNativeID, blurRadius: 0.1 }
          : { dark: theme.mode === 'dark', intensity: 0 })}
      />
    </Animated.View>
  );
}
