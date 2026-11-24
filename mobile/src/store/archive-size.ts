/** Account-wide conversation cache size; coalesce live archive writes before recounting. */
import { useCallback, useEffect } from 'react';
import { accountArchiveUsage, subscribeArchiveChanges } from './archive';
import { useSettingsQuery } from './settings';

export function formatArchiveBytes(bytes: number, partial = false): string {
  if (partial && !bytes) return '—';
  const mb = bytes / 1024 / 1024;
  return `${partial ? '≥ ' : ''}${(partial
    ? Math.floor(mb * 10) / 10
    : mb
  ).toFixed(1)} MB`;
}

export function useAccountArchiveSize(serverUrl?: string, userId?: string) {
  const key = `${serverUrl ?? ''}#${userId ?? ''}#`;
  const read = useCallback(
    () =>
      serverUrl && userId
        ? accountArchiveUsage(serverUrl, userId)
        : Promise.resolve({ bytes: 0, partial: false }),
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
  return {
    ...query,
    value: query.value?.bytes ?? null,
    partial: query.value?.partial ?? false,
  };
}
