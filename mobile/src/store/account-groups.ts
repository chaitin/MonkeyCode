/** Public team labels for account pickers; cached independently from credentials and device data. */
import { useEffect, useMemo, useReducer } from 'react';
import { readBranding } from '../api/branding';
import { groupAccounts, hostKeyOf, labelAccountGroups } from '../lib/accounts';
import type { AccountSummary } from '../services';

const MAX_AGE_MS = 5 * 60_000;
const names = new Map<string, { name: string; updatedAt: number }>();
const requests = new Map<string, Promise<string>>();

/** Login already probes branding, so reuse that trusted result without a second request. */
export function rememberTeamName(serverUrl: string, name: string): void {
  names.set(hostKeyOf(serverUrl), { name: name.trim(), updatedAt: Date.now() });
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

export function useAccountGroups(accounts: AccountSummary[], enabled: boolean) {
  const groups = useMemo(() => groupAccounts(accounts), [accounts]);
  const [, update] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!enabled || !groups.length) return;
    let live = true;
    Promise.all(
      groups.map(group => teamName(group.accounts[0].serverUrl)),
    ).then(() => {
      if (live) update();
    });
    return () => {
      live = false;
    };
  }, [enabled, groups]);
  return labelAccountGroups(
    groups,
    Object.fromEntries([...names].map(([host, value]) => [host, value.name])),
  );
}
