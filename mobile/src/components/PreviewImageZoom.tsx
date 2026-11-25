import React from 'react';
import { StyleSheet } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { RemoteImage } from './RemoteImage';

function limit(value: number, bound: number) {
  'worklet';
  return Math.min(bound, Math.max(-bound, value));
}

export function PreviewImageZoom(props: React.ComponentProps<typeof RemoteImage>) {
  const width = useSharedValue(0), height = useSharedValue(0), aspect = useSharedValue(1);
  const scale = useSharedValue(1), x = useSharedValue(0), y = useSharedValue(0);
  const start = useSharedValue({ scale: 1, anchorX: 0, anchorY: 0 });
  const move = (dx: number, dy: number) => {
    'worklet';
    const w = Math.min(width.value, height.value * aspect.value);
    x.value = limit(dx, Math.max(0, (w * scale.value - width.value) / 2));
    y.value = limit(dy, Math.max(0, (w / aspect.value * scale.value - height.value) / 2));
  };
  const pinch = Gesture.Pinch().onStart(e => {
    start.value = { scale: scale.value,
      anchorX: (e.focalX - width.value / 2 - x.value) / scale.value,
      anchorY: (e.focalY - height.value / 2 - y.value) / scale.value };
  }).onUpdate(e => {
    scale.value = Math.max(1, Math.min(6, start.value.scale * e.scale));
    move(e.focalX - width.value / 2 - start.value.anchorX * scale.value,
      e.focalY - height.value / 2 - start.value.anchorY * scale.value);
  });
  const pan = Gesture.Pan().maxPointers(1).onChange(e => {
    if (e.numberOfPointers === 1 && scale.value > 1) move(x.value + e.changeX, y.value + e.changeY);
  });
  const transform = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));
  return (
    <GestureHandlerRootView style={styles.viewport}>
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan)}>
        <Animated.View style={styles.viewport} onLayout={({ nativeEvent: { layout } }) => {
          width.value = layout.width; height.value = layout.height;
        }}>
          <Animated.View style={[StyleSheet.absoluteFill, transform]}>
            <RemoteImage {...props} style={styles.fill} containerStyle={styles.fill}
              onLoadSize={size => { aspect.value = size.width / size.height; }} />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, viewport: { flex: 1, overflow: 'hidden' } });
