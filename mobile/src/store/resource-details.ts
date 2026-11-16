/** Persist previously opened resource bodies, isolated by account, device and config revision. */
import { useCallback, useEffect, useState } from 'react';
import type {
  ExpertDetailsView,
  SkillContent,
  ResourceDetail,
  UserRule,
} from '../api/settings';
import { ResourceCache } from './resource-cache';
import { t } from '../i18n';
export type SettingsResourceDetail =
  | ExpertDetailsView
  | SkillContent
  | ResourceDetail<UserRule>;
function isDetail(value: unknown): value is SettingsResourceDetail {
  if (!value || typeof value !== 'object') return false;
  if ('prompt' in value)
    return (
      typeof value.prompt === 'string' &&
      'skills' in value &&
      Array.isArray(value.skills) &&
      'rules' in value &&
      Array.isArray(value.rules)
    );
  if ('content' in value) return typeof value.content === 'string';
  return (
    'etag' in value &&
    typeof value.etag === 'string' &&
    'resource' in value &&
    Boolean(
      value.resource &&
        typeof value.resource === 'object' &&
        'content' in value.resource &&
        typeof value.resource.content === 'string',
    )
  );
}
export const resourceDetailCache = new ResourceCache<SettingsResourceDetail>(
  'details',
  isDetail,
);
export function useResourceDetail(
  key: string | null,
  load: () => Promise<SettingsResourceDetail | null>,
) {
  const [, tick] = useState(0);
  const read = useCallback(async () => {
    const value = await load();
    if (!value) throw new Error(t('vx.needCatalog'));
    return value;
  }, [load]);
  useEffect(() => {
    if (!key) return;
    const unsubscribe = resourceDetailCache.subscribe(key, () =>
      tick(x => x + 1),
    );
    resourceDetailCache.refresh(key, read).catch(() => undefined);
    return unsubscribe;
  }, [key, read]);
  const reload = useCallback(
    () =>
      key ? resourceDetailCache.refresh(key, read, 'force') : Promise.resolve(),
    [key, read],
  );
  const refresh = useCallback(
    () =>
      key
        ? resourceDetailCache.refresh(key, read, 'manual')
        : Promise.resolve(),
    [key, read],
  );
  const state = key ? resourceDetailCache.snapshot(key) : null;
  return {
    value: state?.value ?? null,
    loading: state
      ? !state.hydrated || (state.loading && !state.silent)
      : false,
    error: state?.error?.message ?? null,
    reload,
    refresh,
  };
}
