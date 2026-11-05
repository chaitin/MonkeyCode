/** Local read cursors, isolated by server, account and execution device. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { SessionSummary } from '../types';

export interface TaskReads {
  baseline: number;
  read: Record<string, number>;
}
interface Bucket {
  value: TaskReads;
  loaded: boolean;
  loading?: Promise<void>;
  writing: Promise<void>;
}
const buckets = new Map<string, Bucket>();
const listeners = new Set<() => void>();
const empty: ReadonlySet<string> = new Set();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function bucketFor(scope: string): Bucket {
  let bucket = buckets.get(scope);
  if (!bucket) {
    bucket = {
      value: { baseline: Date.now(), read: {} },
      loaded: false,
      writing: Promise.resolve(),
    };
    buckets.set(scope, bucket);
  }
  return bucket;
}
const storageKey = (scope: string) => `task.reads.v1.${scope}`;
function emit() {
  listeners.forEach(listener => listener());
}
function save(scope: string, bucket: Bucket) {
  const raw = JSON.stringify(bucket.value);
  bucket.writing = bucket.writing
    .then(() => AsyncStorage.setItem(storageKey(scope), raw))
    .catch(() => undefined);
}
export function loadTaskReads(scope: string): Promise<void> {
  const bucket = bucketFor(scope);
  if (bucket.loaded) return Promise.resolve();
  if (bucket.loading) return bucket.loading;
  bucket.loading = (async () => {
    try {
      const raw = await AsyncStorage.getItem(storageKey(scope));
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (
        parsed &&
        typeof parsed === 'object' &&
        'baseline' in parsed &&
        typeof parsed.baseline === 'number' &&
        Number.isFinite(parsed.baseline) &&
        'read' in parsed &&
        parsed.read &&
        typeof parsed.read === 'object'
      ) {
        const read = Object.fromEntries(
          Object.entries(parsed.read).filter(
            ([, at]) => typeof at === 'number' && Number.isFinite(at),
          ),
        );
        bucket.value = { baseline: parsed.baseline, read };
      }
    } catch {
      /* An unavailable or corrupt local cursor must not block navigation. */
    }
    bucket.loaded = true;
    save(scope, bucket);
    emit();
  })();
  return bucket.loading;
}
export function unreadTaskIds(
  sessions: readonly SessionSummary[],
  reads: TaskReads,
): ReadonlySet<string> {
  return new Set(
    sessions
      .filter(
        task =>
          !task.archivedAt &&
          Date.parse(task.updatedAt) >
            (reads.read[task.sessionId] ?? reads.baseline),
      )
      .map(task => task.sessionId),
  );
}
export async function markTaskRead(
  scope: string,
  sessionId: string,
  revision: number,
): Promise<void> {
  if (!sessionId || !Number.isFinite(revision) || revision <= 0) return;
  await loadTaskReads(scope);
  const bucket = bucketFor(scope);
  if ((bucket.value.read[sessionId] ?? 0) >= revision) return;
  bucket.value = {
    ...bucket.value,
    read: { ...bucket.value.read, [sessionId]: revision },
  };
  save(scope, bucket);
  emit();
}
export function useUnreadTasks(
  scope: string | null,
  sessions: readonly SessionSummary[],
): ReadonlySet<string> {
  const snapshot = useCallback(
    () => (scope ? bucketFor(scope).value : null),
    [scope],
  );
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (scope) loadTaskReads(scope).catch(() => undefined);
  }, [scope]);
  return useMemo(
    () => (value ? unreadTaskIds(sessions, value) : empty),
    [sessions, value],
  );
}
export function useMarkTaskRead(
  scope: string | null,
  sessionId: string,
  revision: number | null,
  enabled: boolean,
): void {
  useEffect(() => {
    const read = () => {
      if (
        scope &&
        enabled &&
        revision !== null &&
        AppState.currentState === 'active'
      )
        markTaskRead(scope, sessionId, revision).catch(() => undefined);
    };
    read();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') read();
    });
    return () => subscription.remove();
  }, [scope, sessionId, revision, enabled]);
}
