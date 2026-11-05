/** Share gesture ownership with main pages hosted in independent React roots. */
import React, {
  createContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { PanGesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

type DrawerGestureScope = {
  pan: PanGesture;
  touchOwner: SharedValue<number>;
};
export const DrawerPanContext = createContext<DrawerGestureScope | null>(null);
let current: DrawerGestureScope | null = null;
const listeners = new Set<() => void>();
const snapshot = () => current;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(scope: DrawerGestureScope | null) {
  current = scope;
  listeners.forEach(listener => listener());
}

export function useDrawerGestureSource(
  pan: PanGesture,
  touchOwner: SharedValue<number>,
) {
  const scope = useMemo(() => ({ pan, touchOwner }), [pan, touchOwner]);
  useLayoutEffect(() => {
    publish(scope);
    return () => {
      if (current === scope) publish(null);
    };
  }, [scope]);
  return scope;
}

/** Context does not cross NativePage React roots; modal sheets stay independent. */
export function NativeDrawerGestureScope({
  children,
  enabled,
}: {
  children: React.ReactNode;
  enabled: boolean;
}) {
  const scope = useSyncExternalStore(subscribe, snapshot);
  return (
    <DrawerPanContext.Provider
      value={enabled && scope?.pan.config.enabled ? scope : null}
    >
      {children}
    </DrawerPanContext.Provider>
  );
}
