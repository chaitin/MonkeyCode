/**
 * [INPUT]: 依赖 src/api/branding 的匿名探针、src/lib/accounts 的分组与 AsyncStorage。
 * [OUTPUT]: 团队名缓存（落盘）、启动预取 prefetchTeamNames、useAccountGroups 钩子。
 * [POS]: 账号列表的公开团队标签来源；与凭据、设备数据互不相干。
 * [PROTOCOL]:
 *   1. 缓存按 host 存，5 分钟内复用；过期先展示缓存，再静默更新。
 *   2. 登录流程已经探过 branding，rememberTeamName 直接复用那份结果；
 *      其它账号在启动时并发补一次（prefetchTeamNames），失败静默。
 *   3. 必须落盘：只放内存的话冷启动第一次打开账号列表仍然要现拉，
 *      列表会先闪一下旧信息（T18）。
 */

import { useEffect, useMemo, useReducer } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readBranding } from '../api/branding';
import { OEM, oemTeam, displayTeamName } from '../oem';
import { currentLocale } from '../i18n';
import { groupAccounts, hostKeyOf, labelAccountGroups } from '../lib/accounts';
import { createLogger } from '../lib/log';
import type { AccountSummary } from '../services';

const log = createLogger('account-groups');

/**
 * 缓存保鲜期。
 *
 * 落盘那份用来「打开列表就有字」，但超过这个时长的值不当作最新：
 * 会先用它渲染，再后台重探一次。团队改名不常见，5 分钟足够避免重复请求，
 * 又不至于让改过名的团队在列表里挂很久。
 */
const MAX_AGE_MS = 5 * 60_000;

/** 落盘键。值是 `{ [host]: { name, updatedAt } }`。 */
const STORAGE_KEY = 'account-groups.v1';

interface Entry {
  name: string;
  updatedAt: number;
}

const names = new Map<string, Entry>();
const requests = new Map<string, Promise<string>>();
const listeners = new Set<() => void>();
let loaded: Promise<void> | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 读一次磁盘缓存；多次调用共享同一个 Promise。 */
export function loadTeamNames(): Promise<void> {
  if (OEM?.acceptBrandOverride === false) return Promise.resolve();
  if (loaded) return loaded;
  loaded = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return;
      for (const [host, value] of Object.entries(
        parsed as Record<string, unknown>,
      )) {
        const entry = value as Partial<Entry> | null;
        if (
          entry &&
          typeof entry.name === 'string' &&
          typeof entry.updatedAt === 'number'
        ) {
          names.set(host, { name: entry.name, updatedAt: entry.updatedAt });
        }
      }
      emit();
    } catch (error) {
      // 缓存坏了只影响一次现拉，不该让账号列表报错
      log.info('读取团队名缓存失败', { error: String(error) });
    }
  })();
  return loaded;
}

function persist(): void {
  AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(Object.fromEntries([...names])),
  ).catch(() => undefined);
}

/** 登录已经探过 branding，直接复用那份结果，不再发第二次请求。 */
export function rememberTeamName(serverUrl: string, name: string): void {
  if (OEM?.acceptBrandOverride === false) return;
  const host = hostKeyOf(serverUrl);
  const entry = { name: name.trim(), updatedAt: Date.now() };
  const previous = names.get(host);
  if (previous?.name === entry.name) {
    names.set(host, entry);
    return;
  }
  names.set(host, entry);
  persist();
  emit();
}

async function teamName(serverUrl: string): Promise<string> {
  const host = hostKeyOf(serverUrl);
  const cached = names.get(host);
  if (cached && Date.now() - cached.updatedAt < MAX_AGE_MS) return cached.name;
  const pending = requests.get(host);
  if (pending) return pending;
  const request = readBranding(serverUrl, { timeoutMs: 3000 })
    .then(branding => {
      rememberTeamName(serverUrl, branding.workspaceName);
      return branding.workspaceName;
    })
    .catch(() => cached?.name ?? '')
    .finally(() => requests.delete(host));
  requests.set(host, request);
  return request;
}

/** Login already warmed branding; saved-account switches can reuse the same public cache. */
export async function accountTeamName(serverUrl: string): Promise<string> {
  if (OEM?.acceptBrandOverride === false) return oemTeam(currentLocale()) || hostKeyOf(serverUrl);
  await loadTeamNames();
  const host = hostKeyOf(serverUrl);
  const cached = names.get(host)?.name;
  return displayTeamName(cached ?? await teamName(serverUrl), currentLocale()) || host;
}

/**
 * 启动时预取团队名（T18）。
 *
 * 只补还没有缓存 / 缓存过期的 host，并且失败静默：
 * 这是一个锦上添花的信息，探不到就等用户真的打开账号列表时再试。
 * 调用方不必 await——它不阻塞首屏。
 */
export function prefetchTeamNames(serverUrls: readonly string[]): void {
  if (OEM?.acceptBrandOverride === false) return;
  loadTeamNames()
    .then(() =>
      Promise.all(
        [...new Set(serverUrls)].map(url => teamName(url).catch(() => '')),
      ),
    )
    .then(() => emit())
    .catch(() => undefined);
}

export function useAccountGroups(
  accounts: AccountSummary[],
  enabled: boolean,
  options: { alwaysShowHost?: boolean } = {},
) {
  const groups = useMemo(() => groupAccounts(accounts), [accounts]);
  const [, update] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    listeners.add(update);
    // 先读盘：打开列表就能拿到上次记住的团队名，不用先闪一下
    loadTeamNames().catch(() => undefined);
    return () => {
      listeners.delete(update);
    };
  }, []);
  useEffect(() => {
    if (OEM?.acceptBrandOverride === false || !enabled || !groups.length) return;
    let live = true;
    loadTeamNames()
      .then(() =>
        Promise.all(groups.map(group => teamName(group.accounts[0].serverUrl))),
      )
      .then(() => {
        if (live) update();
      });
    return () => {
      live = false;
    };
  }, [enabled, groups]);
  return labelAccountGroups(
    groups,
    Object.fromEntries(groups.map(({ host }) => [host, displayTeamName(
      OEM?.acceptBrandOverride !== false ? names.get(host)?.name ?? '' : '', currentLocale(),
    )])),
    options.alwaysShowHost,
  );
}

/** 测试用：清掉内存与磁盘缓存。 */
export async function resetAccountGroupsForTests(): Promise<void> {
  names.clear();
  requests.clear();
  loaded = null;
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
}
