/** A single layout timeline for process accordions, prose blocks and neighboring message cells. */
import React from 'react';
import type { ViewProps } from 'react-native';
import Animated, { Easing, LinearTransition } from 'react-native-reanimated';
import { useMotionReduced } from './motion';

export const MESSAGE_LAYOUT_TRANSITION = LinearTransition.duration(240).easing(
  Easing.out(Easing.cubic),
);
export function MessageFlow(props: ViewProps) {
  const reduced = useMotionReduced();
  return (
    <Animated.View
      {...props}
      collapsable={false}
      layout={reduced ? undefined : MESSAGE_LAYOUT_TRANSITION}
    />
  );
}
