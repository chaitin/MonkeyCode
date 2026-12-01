/**
 * [INPUT]: 依赖本人审核记录、登录身份和设置列表组件。
 * [OUTPUT]: 分页展示创建、修改和逐对象分享的审核结果、原因及单号。
 * [POS]: 手机设置的 AI 资源入口。审核通过前也可在此查看提交记录。 待审或驳回的创建、修改记录可按审核单打开编辑器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { ROOT_GROUP_ID } from '@monkeyai/protocol';
import { readReviews, reviewPageSize } from '../api/resource-reviews';
import { accountIdentity } from '../api/settings';
import { auth } from '../auth/session';
import { t } from '../i18n';
import { useSettingsQuery } from '../store/settings';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { ResourceLoading } from '../ui/settings/ResourceLoading';
import { ReviewFeedback } from '../ui/settings/ReviewFeedback';
import { ResourceDraftEditor } from '../ui/settings/ResourceDraftEditor';
import type { DraftRef } from '../api/resource-reviews';

const subscribeAccount = (listener: () => void) => auth.onChange(listener);
const kindKeys = { model: 'settingsHome.models', kb: 'reviews.kb', skill: 'settingsHome.skills', expert: 'settingsHome.experts', connector: 'settingsHome.connectors', rule: 'settingsHome.rules' };

export function ResourceReviewsScreen({ onBack }: { onBack(): void }) {
  const account = useSyncExternalStore(subscribeAccount, accountIdentity);
  return <ReviewPage key={account} account={account} onBack={onBack} />;
}

function ReviewPage({ account, onBack }: { account: string; onBack(): void }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<DraftRef | null>(null);
  const load = useCallback((signal?: AbortSignal) => readReviews(account, page, signal), [account, page]);
  const { value, loading, reload, error } = useSettingsQuery(account + '/' + page, load);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') reload(); });
    return () => subscription.remove();
  }, [reload]);
  return <SettingsPage backTestID="reviews-back" title={t('reviews.title')} onBack={onBack} onRefresh={reload} refreshing={loading}>
    {loading && !value && <ResourceLoading />}
    {error && <SettingsRow label={t('c7.retry')} subtitle={error} onPress={reload} />}
    {value && !value.items.length && <SettingsRow label={t(value.unsupported ? 'reviews.unsupported' : 'reviews.empty')} showChevron={false} />}
    {value?.items.map(review => <SettingsSection key={review.id} label={t(kindKeys[review.kind]) + ' · ' + t('reviews.' + review.action)}>
      <SettingsRow label={review.name} detail={<ReviewFeedback status={review.status} reason={review.reason} ticket={review.id} />} showChevron={false} />
      {(review.action === 'create' || review.action === 'update') && review.status !== 'approved' &&
        <SettingsRow label={t('reviews.update')} onPress={() => setEditing({ kind: review.kind, id: review.resourceId, approvalId: review.id })} />}
      {review.targets.map(item => <SettingsRow key={[item.type, item.id, item.subject_type, item.subject_id].join('/')}
        label={item.subject_id === ROOT_GROUP_ID && item.subject_type === 'group' ? t('reviews.everyone') : t('reviews.' + item.subject_type) + ' · ' + item.subject_id}
        subtitle={[(item.type !== review.kind || item.id !== review.resourceId) && t(kindKeys[item.type]) + ' · ' + item.id, item.type === 'kb' && t('reviews.requestedAccess') + ' · ' + t('reviews.' + item.access_level), item.withdrawn && t('reviews.revoked')].filter(Boolean).join(' · ')} showChevron={false} />)}
      {review.waiting && <SettingsRow label={t('reviews.waiting')} showChevron={false} />}
    </SettingsSection>)}
    {page > 1 && <SettingsRow label={t('reviews.prev')} onPress={() => setPage(page - 1)} />}
    {value && page * reviewPageSize < value.total && <SettingsRow label={t('reviews.next')} onPress={() => setPage(page + 1)} />}
    {editing && <ResourceDraftEditor account={account} target={editing} onClose={() => setEditing(null)} onSaved={reload} />}
  </SettingsPage>;
}
