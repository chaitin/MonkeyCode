/** Page-scoped queries discard responses when the account, device or page changes. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import {
  useSettingsCatalog,
  invalidateResourceCatalogs,
} from './resource-catalogs';
export const invalidateSettingsConfig = invalidateResourceCatalogs;

export function useSettingsQuery<T>(
  key: string,
  load: (signal?: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<{
    key: string;
    value: T | null;
    error: string | null;
    loading: boolean;
  }>({ key, value: null, error: null, loading: true });
  const generation = useRef(0);
  const mounted = useRef(true);
  const abort = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const run = ++generation.current;
    setState(s => ({
      key,
      value: s.key === key ? s.value : null,
      error: null,
      loading: true,
    }));
    try {
      const value = await load(controller.signal);
      if (
        mounted.current &&
        !controller.signal.aborted &&
        run === generation.current
      )
        setState({ key, value, loading: false, error: null });
    } catch (e) {
      if (
        mounted.current &&
        !controller.signal.aborted &&
        run === generation.current
      )
        setState(s => ({
          ...s,
          loading: false,
          error: e instanceof Error ? e.message : t('c7.readFailed'),
        }));
    }
  }, [key, load]);
  useEffect(() => {
    mounted.current = true;
    reload();
    return () => {
      mounted.current = false;
      abort.current?.abort();
    };
  }, [reload]);
  return {
    ...(state.key === key
      ? state
      : { value: null, error: null, loading: true }),
    reload,
  };
}
export function useSettingsConfig(
  machineId: string | null,
  accountKey: string,
) {
  return useSettingsCatalog(machineId, accountKey);
}
