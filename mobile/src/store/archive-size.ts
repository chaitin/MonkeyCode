/** Account-wide conversation cache size; coalesce live archive writes before recounting. */
import { useCallback, useEffect } from 'react';
import { accountArchiveBytes, subscribeArchiveChanges } from './archive';
import { useSettingsQuery } from './settings';

export function formatArchiveBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function useAccountArchiveSize(serverUrl?: string, userId?: string) {
  const key = `${serverUrl ?? ''}#${userId ?? ''}#`;
  const read = useCallback(
    () =>
      serverUrl && userId
        ? accountArchiveBytes(serverUrl, userId)
        : Promise.resolve(0),
    [serverUrl, userId],
  );
  const query = useSettingsQuery(key, read);
  const reload = query.reload;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeArchiveChanges(scope => {
      if (!serverUrl || !userId || !scope.startsWith(key)) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        reload().catch(() => undefined);
      }, 500);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [key, reload, serverUrl, userId]);
  return query;
}
