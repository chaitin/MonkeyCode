/** Window geometry is measured outside the draggable conversation Surface. */
import React, { useLayoutEffect, useSyncExternalStore } from 'react';
import {
  initialWindowMetrics,
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type Metrics,
} from 'react-native-safe-area-context';

let metrics: Metrics | null = initialWindowMetrics;
const listeners = new Set<() => void>();
const snapshot = () => metrics;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called only by the untransformed App root, including real window changes. */
export function useWindowSafeAreaSource() {
  const insets = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  useLayoutEffect(() => {
    if (
      metrics &&
      metrics.insets.top === insets.top &&
      metrics.insets.bottom === insets.bottom &&
      metrics.insets.left === insets.left &&
      metrics.insets.right === insets.right &&
      metrics.frame.x === frame.x &&
      metrics.frame.y === frame.y &&
      metrics.frame.width === frame.width &&
      metrics.frame.height === frame.height
    )
      return;
    metrics = { insets, frame };
    listeners.forEach(listener => listener());
  }, [insets, frame]);
}

/**
 * Independent full-screen React roots share window insets, not their transformed
 * visible bounds. Re-measuring those bounds while dragging removes the status-bar
 * padding frame by frame and causes the conversation to reflow during the gesture.
 * Sheets keep their own provider because they have a separate, untransformed host.
 */
export function WindowSafeArea({ children }: { children: React.ReactNode }) {
  const value = useSyncExternalStore(subscribe, snapshot);
  if (!value) return null;
  return (
    <SafeAreaFrameContext.Provider value={value.frame}>
      <SafeAreaInsetsContext.Provider value={value.insets}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}
