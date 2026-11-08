/**
 * Local read cursors, isolated by server, account and execution device.
 *
 * 未读口径：会话至少结束过一轮，且这一轮的更新时刻晚于本地已读游标。
 * 运行中的进度变化不算动态——那只是过程，用户可以等它跑完再看。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { SessionStatus, SessionSummary } from '../types';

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
/**
 * 一轮对话已经结束的状态。
 *
 * - `created`：刚建出来还没跑过，没有可看的结果；
 * - `running`：还在跑，中途 updatedAt 往前走只代表过程；
 * - 其余三种都是结束：`idle` 正常完成、`interrupted` 被中断、`error` 出错。
 *   异常结束同样需要用户知道，所以一并算作「有新动态」。
 */
const TURN_ENDED_STATUSES: ReadonlySet<SessionStatus> = new Set([
  'idle',
  'interrupted',
  'error',
]);

/** 这一轮是否已经结束（不看时间，只看状态）。 */
export function turnEnded(status: SessionStatus): boolean {
  return TURN_ENDED_STATUSES.has(status);
}

/**
 * 这条任务的未读基准时刻：本机游标与其他端已读时刻取更晚的那个。
 *
 * 本机没看过（或只看过更早的一轮）而别的端已经看过最新一轮时，这条就不再算未读。
 * readAt 缺失（旧运行时）或时间非法时退回本机游标，不影响原有判定。
 */
function readBaseline(task: SessionSummary, reads: TaskReads): number {
  const local = reads.read[task.sessionId] ?? reads.baseline;
  const remote = task.readAt ? Date.parse(task.readAt) : NaN;
  return Number.isFinite(remote) ? Math.max(local, remote) : local;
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
          // 至少一轮结束了才算：运行中的 updatedAt 变化不是「有新动态」
          turnEnded(task.status) &&
          Date.parse(task.updatedAt) > readBaseline(task, reads),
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
/**
 * 已经上报给 runtime 的修订号，按作用域和会话记。
 *
 * 只用来去重：同一个 revision 反复渲染、切前后台、重进页面都不重复写服务端。
 * 不落盘——重装或重启后再报一次是幂等的，服务端只前进不后退。
 */
const reportedReads = new Map<string, number>();

export function useMarkTaskRead(
  scope: string | null,
  sessionId: string,
  revision: number | null,
  enabled: boolean,
  /** 把「我看过了」告诉 runtime；缺省时只维护本机游标（旧服务端） */
  report?: (sessionId: string) => void,
): void {
  useEffect(() => {
    const read = () => {
      if (
        scope &&
        enabled &&
        revision !== null &&
        AppState.currentState === 'active'
      ) {
        markTaskRead(scope, sessionId, revision).catch(() => undefined);
        const key = `${scope}\n${sessionId}`;
        if (report && (reportedReads.get(key) ?? 0) < revision) {
          reportedReads.set(key, revision);
          report(sessionId);
        }
      }
    };
    read();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') read();
    });
    return () => subscription.remove();
  }, [scope, sessionId, revision, enabled, report]);
}

/** 退出登录、换账号时清空上报去重记录。 */
export function resetReportedReads(): void {
  reportedReads.clear();
}
