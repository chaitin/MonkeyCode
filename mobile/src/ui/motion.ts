/** Combine the saved app preference with live system accessibility; never persist system changes. */
import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useUI } from '../store/ui';

let systemReduced: boolean | undefined;
let subscription: { remove(): void } | undefined;
let revision = 0;
const listeners = new Set<() => void>();
function update(value: boolean) {
  if (systemReduced === value) return;
  systemReduced = value;
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const requestRevision = ++revision;
    subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      value => {
        revision++;
        update(value);
      },
    );
    AccessibilityInfo.isReduceMotionEnabled()
      .then(value => {
        if (revision === requestRevision && listeners.size) update(value);
      })
      .catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      revision++;
      subscription?.remove();
      subscription = undefined;
    }
  };
}
const snapshot = () => systemReduced;
export function useMotionReduced(): boolean {
  const preference = useUI().motionReduced;
  const initialSystemValue = useReducedMotion();
  const liveSystemValue = useSyncExternalStore(subscribe, snapshot, snapshot);
  return preference || (liveSystemValue ?? initialSystemValue);
}
