/** Shared wallpaper geometry for conversation content and its scroll-driven header. */
import React, { useCallback, useState } from 'react';
import {
  Image,
  View,
  StyleSheet,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import { useUI } from '../store/ui';

export type ConversationBackgroundSource = {
  uri: string;
  width: number;
  height: number;
  opacity: number;
};

export function useConversationBackground() {
  const { chatBackground, chatBackgroundOpacity } = useUI();
  const window = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width <= 0 || height <= 0) return;
    setSize(previous =>
      previous?.width === width && previous.height === height
        ? previous
        : { width, height },
    );
  }, []);
  return {
    background: chatBackground
      ? {
          uri: chatBackground,
          width: size?.width ?? window.width,
          height: size?.height ?? window.height,
          opacity: chatBackgroundOpacity,
        }
      : undefined,
    onLayout,
  };
}

export function ConversationBackground({
  source,
}: {
  source?: ConversationBackgroundSource;
}) {
  return source ? (
    <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
      <Image
        testID="conversation-background"
        source={{ uri: source.uri }}
        resizeMode="cover"
        style={[styles.image, { opacity: source.opacity }]}
      />
    </View>
  ) : null;
}

const styles = StyleSheet.create({
  image: {
    ...StyleSheet.absoluteFillObject,
  },
});
