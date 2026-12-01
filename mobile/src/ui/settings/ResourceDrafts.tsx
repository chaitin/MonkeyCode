/**
 * [INPUT]: 订阅登录身份与应用前台事件，依赖账号作者清单和设备目录编号。
 * [OUTPUT]: 展示目录外的本人条目，以及正式资源的修订状态、意见和单号。
 * [POS]: 手机资源设置展示层。草稿行按审核单打开作者编辑器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { auth } from '../../auth/session';
import type { ShareableResourceType } from '@monkeyai/protocol';
import { accountIdentity } from '../../api/settings';
import { readPersonalInventory } from '../../api/resource-reviews';
import { t } from '../../i18n';
import { useSettingsQuery } from '../../store/settings';
import { SettingsRow } from './SettingsRow';
import { SettingsSection } from './SettingsSection';
import { DraftFeedback } from './ReviewFeedback';
import { ResourceDraftEditor } from './ResourceDraftEditor';
import type { DraftRef } from '../../api/resource-reviews';

const subscribeAccount = (listener: () => void) => auth.onChange(listener);

export function usePersonalInventory(kind?: ShareableResourceType) {
  const account = useSyncExternalStore(subscribeAccount, accountIdentity);
  const load = useCallback((signal?: AbortSignal) => account && kind ? readPersonalInventory(account, kind, signal) : Promise.resolve([]), [account, kind]);
  const query = useSettingsQuery(account + '/' + kind, load);
  const { reload } = query;
  useEffect(() => {
    if (!account || !kind) return;
    const listener = AppState.addEventListener('change', state => { if (state === 'active') reload(); });
    return () => listener.remove();
  }, [account, kind, reload]);
  const inventory = useMemo(() => new Map(query.value?.map(draft => [draft.id, draft])), [query.value]);
  return { account, kind, inventory, reload: query.reload, error: query.error };
}

export function MissingDraftRows({ reviews, catalogIds }: { reviews: ReturnType<typeof usePersonalInventory>; catalogIds: Set<string> }) {
  const batchSize = 30;
  const [limit, setLimit] = useState(batchSize);
  const [editing, setEditing] = useState<{ account: string; target: DraftRef } | null>(null);
  const rows = [...reviews.inventory.values()].filter(draft => !catalogIds.has(draft.id));
  if (!rows.length && !reviews.error) return null;
  return <SettingsSection label={t('c4.personal')}>
    {reviews.error && <SettingsRow label={t('c7.retry')} subtitle={reviews.error} onPress={reviews.reload} />}
    {rows.slice(0, limit).map(draft => <SettingsRow key={draft.id} label={draft.name} subtitle={draft.status ? undefined : t('reviews.published')} detail={draft.status && <DraftFeedback draft={draft} />}
      showChevron={Boolean(draft.approvalId)} onPress={draft.approvalId && reviews.kind ? () => setEditing({ account: reviews.account, target: { id: draft.id, kind: reviews.kind!, approvalId: draft.approvalId! } }) : undefined} />)}
    {editing && editing.account === reviews.account && <ResourceDraftEditor account={reviews.account} target={editing.target} onClose={() => setEditing(null)} onSaved={reviews.reload} />}
    {rows.length > limit && <SettingsRow label={t('comp.loadMore')} onPress={() => setLimit(value => value + batchSize)} />}
  </SettingsSection>;
}
