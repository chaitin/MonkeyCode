/**
 * [INPUT]: 依赖账号身份、策略查询、设备目录与页面生命周期。
 * [OUTPUT]: 提供按账号读取成员写入策略、刷新和丢弃过期响应的设置查询。
 * [POS]: 设置页的查询边界，成员策略仅在页面内存中保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { ShareableResourceType } from '@monkeyai/protocol';
import { auth } from '../auth/session';
import { accountIdentity, readMemberResourcePolicy } from '../api/settings';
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

function subscribeAccount(listener: () => void) { return auth.onChange(listener); }

/** 只在有个人资源写入口的页面查询，页面卸载时丢弃策略。 */
export function useMemberResourceWritePolicy(kind?: ShareableResourceType) {
  const account = useSyncExternalStore(subscribeAccount, accountIdentity);
  const load = useCallback((signal?: AbortSignal) => kind && account
    ? readMemberResourcePolicy(account, signal) : Promise.resolve(null), [account, kind]);
  const { value, loading, error, reload } = useSettingsQuery(account, load);
  useEffect(() => {
    if (!kind) return;
    const listener = AppState.addEventListener('change', status => { if (status === 'active') reload(); });
    return () => listener.remove();
  }, [kind, reload]);
  const mode = kind && value?.[kind].write;
  const hint = mode === 'deny' ? t('resources.writeDenied') : mode === 'approval' ? t('resources.writeApproval') : '';
  return {
    canWrite: Boolean(account) && !(loading && !value) && mode !== 'deny',
    hint: [hint, error && t('resources.policyUnavailable')].filter(Boolean).join(' '),
    loading, refresh: reload,
  };
}
