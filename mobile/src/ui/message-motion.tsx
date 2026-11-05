/** A single layout timeline for process accordions, prose blocks and neighboring message cells. */
import React from 'react';
import type { ViewProps } from 'react-native';
import Animated, { Easing, LinearTransition } from 'react-native-reanimated';
import { useMotionReduced } from './motion';
import { useProcessBulkClosing } from './process-disclosure';
import { PROCESS_COLLAPSE_DURATION_MS } from '../lib/process-disclosure';

export const MESSAGE_LAYOUT_TRANSITION = LinearTransition.duration(240).easing(
  Easing.out(Easing.cubic),
);
export const PROCESS_COLLAPSE_TRANSITION = LinearTransition.duration(
  PROCESS_COLLAPSE_DURATION_MS,
).easing(Easing.linear);
export function MessageFlow({
  animateLayout = true,
  ...props
}: ViewProps & { animateLayout?: boolean }) {
  const reduced = useMotionReduced();
  const bulk = useProcessBulkClosing();
  return (
    <Animated.View
      {...props}
      collapsable={false}
      layout={
        reduced || !animateLayout
          ? undefined
          : bulk
          ? PROCESS_COLLAPSE_TRANSITION
          : MESSAGE_LAYOUT_TRANSITION
      }
    />
  );
}
