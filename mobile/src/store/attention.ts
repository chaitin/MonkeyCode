/** Pending decisions received from the runtime, scoped to the signed-in account and device. */
import { useCallback, useSyncExternalStore } from 'react';

const pending = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const empty: ReadonlySet<string> = new Set();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function setTaskAttention(
  machineId: string,
  sessionId: string,
  waiting: boolean,
): void {
  if (!machineId) return;
  const previous = pending.get(machineId) ?? empty;
  if (previous.has(sessionId) === waiting) return;
  const next = new Set(previous);
  if (waiting) next.add(sessionId);
  else next.delete(sessionId);
  pending.set(machineId, next);
  for (const listener of listeners) listener();
}

export function resetTaskAttention(): void {
  pending.clear();
  for (const listener of listeners) listener();
}

export function useTaskAttention(machineId: string): ReadonlySet<string> {
  const snapshot = useCallback(
    () => pending.get(machineId) ?? empty,
    [machineId],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
