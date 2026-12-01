/**
 * [INPUT]: 依赖当前账号、作者草稿详情、成员写入策略与条件更新。
 * [OUTPUT]: 提供六类草稿的文本编辑表单，仅提交用户改动的字段。
 * [POS]: 手机资源列表和审核记录共用的作者编辑入口。草稿保留在表单内存中。 写入成功后刷新作者列表。 表单从同一详情显示本次审核意见。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useCallback, useRef, useState } from 'react';
import { Modal } from 'react-native';
import { readEditableDraft, saveEditableDraft, type DraftField, type DraftRef } from '../../api/resource-reviews';
import { t } from '../../i18n';
import { useMemberResourceWritePolicy, useSettingsQuery } from '../../store/settings';
import { showToast } from '../toast';
import { SettingsButton, SettingsField, SettingsInput } from './controls';
import { SettingsPage } from './SettingsPage';
import { SettingsSection } from './SettingsSection';
import { SettingsRow } from './SettingsRow';
import { ReviewFeedback } from './ReviewFeedback';
import { ResourceLoading } from './ResourceLoading';

const labels = { name: 'resources.nameField', display_name: 'resources.nameField', description: 'settingsDetail.description',
  model_id: 'modelForm.upstreamId', content: 'resources.contentField', prompt: 'resources.rolePrompt', url: 'URL', base_url: 'modelForm.baseUrl' } as const;

export function ResourceDraftEditor({ account, target, onClose, onSaved }: { account: string; target: DraftRef; onClose(): void; onSaved(): void }) {
  const policy = useMemberResourceWritePolicy(target.kind);
  const load = useCallback((signal?: AbortSignal) => readEditableDraft(account, target, signal), [account, target]);
  const { value, loading, error, reload } = useSettingsQuery(account + '/' + target.approvalId, load);
  const [edits, setEdits] = useState<Partial<Record<DraftField, string>>>({});
  const [saving, setSaving] = useState(false), [failure, setFailure] = useState('');
  const sending = useRef(false);
  const changed = value?.fields.some(field => edits[field.key] !== undefined && edits[field.key] !== field.value);
  const valid = value?.fields.every(field => {
    if (field.key === 'description' || (target.kind === 'skill' && field.key === 'content' && !field.value && edits.content === undefined)) return true;
    const text = edits[field.key] ?? field.value;
    return Boolean(text.trim()) || (field.redacted && text === '');
  });
  const close = () => { if (!sending.current) onClose(); };
  async function save() {
    if (!value || !changed || !valid || !policy.canWrite || sending.current) return;
    sending.current = true; setSaving(true); setFailure('');
    try {
      const receipt = await saveEditableDraft(account, target, value, edits);
      showToast(receipt.approval_id ? t('modelForm.reviewPending') + ' · ' + receipt.approval_id : t('common.done'));
      onSaved(); onClose();
    } catch (cause) { setFailure(cause instanceof Error ? cause.message : t('common.saveFailed')); }
    finally { sending.current = false; setSaving(false); }
  }
  const problem = failure || error;
  return <Modal visible onRequestClose={close} animationType="slide">
    <SettingsPage title={t('reviews.update')} backTestID="draft-edit-back" onBack={close} description={policy.hint}
      footer={<SettingsButton disabled={loading || saving || !changed || !valid || !policy.canWrite} onPress={save}><SettingsButton.Label>{t('resources.save')}</SettingsButton.Label></SettingsButton>}>
      {loading && <ResourceLoading />}
      {problem && <SettingsRow label={t('c7.retry')} subtitle={problem === 'resource_draft_changed' ? t('reviews.draftChanged') : problem} onPress={() => { setEdits({}); setFailure(''); reload(); }} />}
      {value && <SettingsSection label={value.fields.find(field => field.key === 'name' || field.key === 'display_name')?.value || t('reviews.update')} padded>
        <ReviewFeedback status={value.status} effective={value.effective} reason={value.reason} ticket={target.approvalId} />
        {value.fields.map(field => <SettingsField key={field.key} label={field.key === 'url' ? 'URL' : t(labels[field.key])}>
        <SettingsInput value={edits[field.key] ?? field.value} editable={!saving && policy.canWrite} multiline={['description', 'content', 'prompt'].includes(field.key)}
          placeholder={field.redacted ? t('reviews.keepRedacted') : undefined} onChangeText={text => setEdits(previous => ({ ...previous, [field.key]: text }))} />
      </SettingsField>)}</SettingsSection>}
    </SettingsPage>
  </Modal>;
}
