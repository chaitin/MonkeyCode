/**
 * [INPUT]: 依赖 React 的订阅原语；不自己发请求。
 * [OUTPUT]: 「哪些任务有新回复」的跨页面共享集合，以及 useTaskUnread 钩子。
 * [POS]: 未读提示的读侧；唯一的写方是 components/ReplyBanner（它手上有会话列表与未读游标）。
 * [PROTOCOL]:
 *   1. 这里只存结论（sessionId 集合），不重新算未读。未读口径在 store/task-reads：
 *      至少一轮已结束（idle / interrupted / error）且 updatedAt 晚于本地已读游标即未读，
 *      运行中的进度变化不算；冷启动基线由 task-reads 自己兜。
 *   2. 按 machineId 隔离：换设备不能沿用上一台设备的未读。
 *   3. 侧栏高亮、标题左侧小红点、气泡通知都读这一份，避免三处各算一遍口径不一（T22）。
 */
import { useCallback, useSyncExternalStore } from 'react';

const unread = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const empty: ReadonlySet<string> = new Set();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 由 ReplyBanner 调用：整份替换某台设备的未读集合。 */
export function setTaskUnread(
  machineId: string,
  sessionIds: ReadonlySet<string>,
): void {
  if (!machineId) return;
  const previous = unread.get(machineId) ?? empty;
  if (
    previous.size === sessionIds.size &&
    [...sessionIds].every(id => previous.has(id))
  ) {
    return;
  }
  if (sessionIds.size === 0) unread.delete(machineId);
  else unread.set(machineId, new Set(sessionIds));
  emit();
}

/** 退出登录 / 换账号时清空。 */
export function resetTaskUnread(): void {
  if (unread.size === 0) return;
  unread.clear();
  emit();
}

export function useTaskUnread(machineId: string): ReadonlySet<string> {
  const snapshot = useCallback(
    () => unread.get(machineId) ?? empty,
    [machineId],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** 只看「有没有」的调用方用它，避免拿到集合后在 render 里再算长度。 */
export function useHasUnread(machineId: string): boolean {
  return useTaskUnread(machineId).size > 0;
}
