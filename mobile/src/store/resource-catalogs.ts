/** Shared persisted configuration catalog; cache only fields used for resource presentation/defaults. */
import { useCallback, useEffect, useState } from 'react';
import {
  accountIdentity,
  assertAccount,
  readSettingsConfig,
  type SettingsConfig,
  type SettingsResource,
} from '../api/settings';
import { ResourceCache, type RefreshMode } from './resource-cache';
import { t } from '../i18n';

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));
const resources = (value: unknown) =>
  Array.isArray(value) &&
  value.every(
    x => object(x) && typeof x.id === 'string' && typeof x.name === 'string',
  );
export function isCachedSettingsConfig(
  value: unknown,
): value is SettingsConfig {
  if (!object(value) || !object(value.server)) return false;
  const server = value.server;
  return (
    ['rules', 'skills', 'experts', 'connectors'].every(k =>
      resources(server[k]),
    ) &&
    [
      'resourceRules',
      'resourceSkills',
      'expertSummaries',
      'skills',
      'experts',
    ].every(k => value[k] === undefined || resources(value[k])) &&
    object(value.resourcePreferences) &&
    object(value.resourcePreferences.enabled) &&
    object(value.resourcePreferences.tool_states) &&
    object(value.resourcePreferences.connector_bindings) &&
    object(value.display) &&
    typeof value.display.tool_summaries === 'boolean' &&
    Number.isSafeInteger(value.viewRevision)
  );
}
function presentation(item: SettingsResource): SettingsResource {
  const {
    id,
    name,
    description,
    content,
    resourceId,
    command_name,
    required,
    ownership_type,
    user,
    prompt,
    referenceId,
    source,
    skill_ids,
    rule_ids,
    origin,
    scope,
  } = item;
  return {
    id,
    name,
    description,
    content,
    resourceId,
    command_name,
    required,
    ownership_type,
    user: user ? { id: user.id, name: user.name } : user,
    prompt,
    referenceId,
    source,
    skill_ids,
    rule_ids,
    origin,
    scope,
  };
}
function presentationConfig(config: SettingsConfig): SettingsConfig {
  return {
    viewRevision: config.viewRevision,
    display: config.display,
    resourcePreferences: config.resourcePreferences,
    server: {
      rules: config.server.rules.map(presentation),
      skills: config.server.skills.map(presentation),
      experts: config.server.experts.map(presentation),
      connectors: config.server.connectors.map(presentation),
    },
    resourceRules: (config.resourceRules || []).map(presentation),
    resourceSkills: (config.resourceSkills || []).map(presentation),
    expertSummaries: (config.expertSummaries || []).map(presentation),
    skills: (config.skills || []).map(presentation),
    experts: config.experts?.map(presentation),
  };
}
export const settingsResourceCache = new ResourceCache<SettingsConfig>(
  'config',
  isCachedSettingsConfig,
);
const catalogKey = (account: string, machine: string) =>
  JSON.stringify([account, machine]);
const activeCatalogs = new Map<
  string,
  { account: string; machine: string; users: number }
>();
export function loadSettingsCatalog(
  machine: string | null,
  account: string,
  mode: RefreshMode = 'auto',
): Promise<void> {
  if (!machine || !account) return Promise.resolve();
  const key = catalogKey(account, machine);
  return settingsResourceCache.refresh(
    key,
    async () => {
      assertAccount(account);
      const value = await readSettingsConfig(machine);
      assertAccount(account);
      return presentationConfig(value);
    },
    mode,
  );
}
export function useSettingsCatalog(machine: string | null, account: string) {
  const key = machine && account ? catalogKey(account, machine) : null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!key || !machine) return;
    const active = activeCatalogs.get(key) || { account, machine, users: 0 };
    active.users++;
    activeCatalogs.set(key, active);
    const unsubscribe = settingsResourceCache.subscribe(key, () =>
      tick(x => x + 1),
    );
    loadSettingsCatalog(machine, account).catch(() => undefined);
    return () => {
      unsubscribe();
      if (--active.users === 0) activeCatalogs.delete(key);
    };
  }, [key, account, machine]);
  const reload = useCallback(
    () => loadSettingsCatalog(machine, account, 'force'),
    [account, machine],
  );
  const refresh = useCallback(
    () => loadSettingsCatalog(machine, account, 'manual'),
    [account, machine],
  );
  const state = key ? settingsResourceCache.snapshot(key) : null;
  return {
    value: state?.value ?? null,
    loading: state
      ? !state.hydrated || (state.loading && !state.silent)
      : false,
    error: !machine ? t('c7.chooseDeviceFirst') : state?.error?.message ?? null,
    reload,
    refresh,
  };
}
export function invalidateResourceCatalogs(): void {
  for (const [key, target] of activeCatalogs) {
    if (target.account !== accountIdentity()) continue;
    settingsResourceCache.invalidate(key);
    loadSettingsCatalog(target.machine, target.account, 'force').catch(
      () => undefined,
    );
  }
}
