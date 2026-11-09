/** Continuous native conversation blur, enabled exclusively on iPhone. */
import React from 'react';
import {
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
import { drawerEffectProgress, drawerUsesBlur } from '../ui/drawer-motion';
import { useTheme } from '../ui/ThemeProvider';

let cachedHost: React.ComponentType<any> | undefined;
function blurHost(): React.ComponentType<any> | null {
  if (!drawerUsesBlur()) return null;
  try {
    if (!UIManager.hasViewManagerConfig('MonkeyConversationBlur')) return null;
    if (!cachedHost) {
      const BlurView = requireNativeComponent<
        ViewProps & { intensity?: number; dark?: boolean }
      >('MonkeyConversationBlur');
      cachedHost = Animated.createAnimatedComponent(BlurView);
    }
    return cachedHost;
  } catch {
    return null;
  }
}

export function ConversationBlur({
  progress,
}: {
  progress: SharedValue<number>;
}) {
  const Host = blurHost();
  return Host ? <IPhoneBlur Host={Host} progress={progress} /> : null;
}

function IPhoneBlur({
  Host,
  progress,
}: {
  Host: React.ComponentType<any>;
  progress: SharedValue<number>;
}) {
  const theme = useTheme();
  const animatedProps = useAnimatedProps(() => ({
    intensity: drawerEffectProgress(progress.value) * 0.1,
  }));
  const visibility = useAnimatedStyle(() => ({
    opacity: progress.value <= 0 ? 0 : 1,
  }));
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
        dark={theme.mode === 'dark'}
        intensity={0}
      />
    </Animated.View>
  );
}
