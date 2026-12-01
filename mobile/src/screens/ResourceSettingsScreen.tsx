/**
 * [INPUT]: 依赖本人审核状态展示未发布的首版和已发布资源的修订。 依赖设备资源目录、当前账号规则写入策略与保存回执。
 * [OUTPUT]: 展示资源列表与默认开关，创建和修改个人规则前检查策略并区分审核单。
 * [POS]: 移动设置的资源分区，规则正文与设备启用偏好分别提交。 保存已有规则前核对草稿基线。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ResourceWriteReceipt } from '@monkeyai/protocol/resource-writes';
import { resourceForEditing, readEditReview } from '@monkeyai/protocol/resource-reviews';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { DraftFeedback, ReviewFeedback } from '../ui/settings/ReviewFeedback';
import { MissingDraftRows, usePersonalInventory } from '../ui/settings/ResourceDrafts';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { auth } from '../auth/session';
import {
  accountIdentity,
  requestSettings,
  setResourceDefault,
  type SettingsResource,
  type ResourceDetail,
  type UserRule,
  type ExpertDetailsView,
  type SkillContent,
} from '../api/settings';
import { useSettingsConfig, invalidateSettingsConfig, useMemberResourceWritePolicy } from '../store/settings';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import {
  SettingsButton,
  SettingsControlField,
  SettingsField,
  SettingsInput,
  SettingsSwitch,
} from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { Markdown } from '../components/markdown/Render';
import { ResourceLoading } from '../ui/settings/ResourceLoading';
import { useDeferredMount } from '../ui/settings/use-deferred-mount';
import { t } from '../i18n';
import { useResourceDetail } from '../store/resource-details';
import {
  settingsResourceLists,
  groupSettingsResources,
  resourceSubtitle,
  type ResourcePage,
} from '../lib/settings-resources';

export type { ResourcePage } from '../lib/settings-resources';
const emptyItems: SettingsResource[] = [];
/** 页面标题。用取值函数：写成常量会在模块加载时就定下文案。 */
const titles: Record<ResourcePage, () => string> = {
  experts: () => t('settingsDetail.experts'),
  skills: () => t('settingsDetail.skills'),
  rules: () => t('settingsDetail.rules'),
  connectors: () => t('settingsDetail.connectors'),
};
export function QueryState({
  loading,
  error,
  reload,
}: {
  loading: boolean;
  error: string | null;
  reload(): Promise<void>;
}) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.message}>
      {loading ? <ResourceLoading /> : null}
      {error ? (
        <>
          <Text accessibilityRole="alert" style={styles.muted}>
            {error}
          </Text>
          <SettingsButton
            variant="secondary"
            onPress={() =>
              reload().catch(e =>
                showToast(
                  e instanceof Error ? e.message : t('resources.readFailed'),
                ),
              )
            }
          >
            <SettingsButton.Label>{t('c7.retry')}</SettingsButton.Label>
          </SettingsButton>
        </>
      ) : null}
    </View>
  );
}
export function ResourceSettingsScreen({
  page,
  machineId,
  deviceName,
  resourceId,
  onBack,
  onSelect,
}: {
  page: ResourcePage;
  machineId: string | null;
  deviceName: string;
  resourceId?: string;
  onBack(): void;
  onSelect(id: string): void;
}) {
  const styles = useStyles(makeStyles);
  const policy = useMemberResourceWritePolicy(page === 'rules' ? 'rule' : undefined);
  const kinds = { experts: 'expert', skills: 'skill', rules: 'rule', connectors: 'connector' } as const;
  const reviews = usePersonalInventory(!resourceId ? kinds[page] : undefined);
  const accountKey = accountIdentity();
  const query = useSettingsConfig(machineId, accountKey);
  // 列表页可能一次挂几十上百行 HeroUI 列表项；先出页头与指示器，下一帧再挂列表。
  // 详情页内容很少，不必多等一帧。
  const deferred = useDeferredMount();
  const mounted = Boolean(resourceId) || deferred;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const config = query.value;
  const userId = auth.current()?.userId;
  const lists = useMemo(
    () => (config ? settingsResourceLists(config) : null),
    [config],
  );
  const items = lists?.[page] ?? emptyItems;
  // 以小块为虚拟单元：同一来源仍是一张连续卡片，不让一个大分组撑满首帧。
  const chunks = useMemo(
    () =>
      groupSettingsResources(items, userId).flatMap(group => {
        const blocks = [];
        for (let i = 0; i < group.items.length; i += 4) {
          blocks.push({
            group,
            items: group.items.slice(i, i + 4),
            first: i === 0,
            last: i + 4 >= group.items.length,
          });
        }
        return blocks;
      }),
    [items, userId],
  );
  const selected = items.find(x => x.id === resourceId);
  const editRule = page === 'rules' && resourceId !== undefined;
  const detailLoad = useCallback(async () => {
    if (!resourceId || resourceId === 'new') return null;
    if (!config) return null;
    const localExpert = config.experts?.find(
      x => x.id === resourceId && x.source !== 'server',
    );
    if (page === 'experts' && localExpert)
      return {
        expert_id: localExpert.id,
        name: localExpert.name,
        prompt: localExpert.prompt || '',
        version: 'local',
        available: true,
        issues: [],
        connectors: [],
        skills: (localExpert.skill_ids || []).map(id => ({
          id,
          name: config.resourceSkills?.find(x => x.id === id)?.name || id,
          description: '',
        })),
        rules: (localExpert.rule_ids || []).map(id => ({
          id,
          name: config.resourceRules?.find(x => x.id === id)?.name || id,
          content: '',
          required: false,
        })),
      } satisfies ExpertDetailsView;
    const localSkill = config.skills?.find(x => x.id === resourceId);
    if (
      page === 'skills' &&
      localSkill &&
      !config.server.skills.some(x => x.id === resourceId)
    )
      return {
        content: [localSkill.description, t('resources.skillContentOnDesktop')]
          .filter(Boolean)
          .join('\n\n'),
      } satisfies SkillContent;
    if (page === 'rules')
      return requestSettings<ResourceDetail<UserRule>>(
        machineId,
        '_monkeyai/resources/get',
        { kind: 'rule', id: resourceId },
      );
    if (page === 'experts')
      return requestSettings<ExpertDetailsView>(
        machineId,
        '_monkeyai/resources/experts/details',
        { id: resourceId },
      );
    return requestSettings<SkillContent>(
      machineId,
      '_monkeyai/resources/skills/content',
      { id: resourceId },
    );
  }, [machineId, resourceId, page, config]);
  const detail = useResourceDetail(
    resourceId && resourceId !== 'new' && config
      ? JSON.stringify([
          accountKey,
          machineId,
          page,
          resourceId,
          config.viewRevision,
        ])
      : null,
    detailLoad,
  );
  const editReview = detail.value && 'resource' in detail.value ? readEditReview(detail.value.resource) : undefined;
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  useEffect(() => {
    if (page === 'rules' && detail.value && 'resource' in detail.value) {
      const rule = resourceForEditing(detail.value.resource);
      setName(rule.name);
      setBody(rule.content);
    } else if (resourceId === 'new') {
      setName('');
      setBody('');
    }
  }, [page, resourceId, detail.value]);
  const changeDefault = async (id: string, enabled: boolean) => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await setResourceDefault(machineId, id, enabled);
      await query.reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : t('resources.saveFailed'));
    } finally {
      setSaving(false);
    }
  };
  const canEdit =
    resourceId === 'new' ||
    Boolean(
      selected &&
        !selected.required &&
        selected.ownership_type === 'user' &&
        selected.user?.id === userId,
    );
  const saveRule = async () => {
    if (saving || !policy.canWrite || !canEdit || !name.trim() || !body.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const existing =
        detail.value && 'resource' in detail.value ? detail.value : null;
      if (resourceId !== 'new' && (!existing || detail.loading || detail.error))
        throw new Error(t('resources.needLatestRule'));
      if (existing && resourceId) {
        const current = await requestSettings<ResourceDetail<UserRule>>(machineId, '_monkeyai/resources/get', { kind: 'rule', id: resourceId, forEdit: true });
        const before = resourceForEditing(existing.resource);
        const latest = resourceForEditing(current.resource);
        if (current.etag !== existing.etag || latest.approval_id !== before.approval_id || latest.name !== before.name || latest.content !== before.content) {
          throw new Error(t('reviews.draftChanged'));
        }
      }
      const receipt = await requestSettings<ResourceWriteReceipt>(
        machineId,
        '_monkeyai/resources/save',
        {
          kind: 'rule',
          input: { name: name.trim(), content: body },
          ...(existing ? { id: resourceId, etag: existing.etag } : {}),
        },
        true,
      );
      if (receipt.approval_id) {
        showToast(t('modelForm.reviewPending') + ' (' + receipt.approval_id + ')');
      } else {
        showToast(t('resources.ruleSaved'));
        invalidateSettingsConfig();
      }
      onBack();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : t('resources.saveFailed'));
    } finally {
      setSaving(false);
    }
  };
  const prefKey = (x: SettingsResource) =>
    page === 'rules' ? `rule/server/${x.id}` : x.resourceId || x.id;
  const refreshRules = async () => {
    if (resourceId) await policy.refresh();
    else await Promise.all([policy.refresh(), query.refresh(), reviews.reload()]);
  };
  const scopeHint =
    page === 'rules'
      ? t('resources.ruleScopeHint', { device: deviceName })
      : t('resources.skillScopeHint', { device: deviceName });
  return (
    <SettingsPage
      title={
        resourceId
          ? editRule
            ? resourceId === 'new'
              ? t('resources.createRule')
              : t('resources.editRule')
            : selected?.name || titles[page]()
          : titles[page]()
      }
      onBack={onBack}
      backTestID="resources-back"
      renderScrollBody={
        resourceId
          ? undefined
          : (header, contentContainerStyle) => (
              <FlatList
                style={styles.list}
                contentContainerStyle={contentContainerStyle}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                data={mounted ? chunks : []}
                initialNumToRender={3}
                maxToRenderPerBatch={2}
                windowSize={3}
                keyExtractor={chunk =>
                  JSON.stringify([chunk.group.source, chunk.items[0].id])
                }
                ListHeaderComponent={header}
                renderItem={({ item: chunk }) => (
                  <SettingsSection
                    first={chunk.first}
                    last={chunk.last}
                    label={chunk.group.title}
                    value={t('resources.itemCount', {
                      count: chunk.group.items.length,
                    })}
                    testID={
                      chunk.first
                        ? `resources-group-${chunk.group.source}`
                        : undefined
                    }
                  >
                    {chunk.items.map(x => (
                      <SettingsRow
                        key={x.id}
                        label={x.name}
                        subtitle={resourceSubtitle(x, userId)}
                        detail={reviews.inventory.get(x.id)?.status && <DraftFeedback draft={reviews.inventory.get(x.id)} name={x.name} />}
                        subtitleLines={reviews.inventory.get(x.id)?.status ? 0 : page === 'skills' ? 1 : undefined}
                        testID={`resource-row-${x.id}`}
                        value={x.required ? t('resources.required') : undefined}
                        icon={
                          page === 'experts'
                            ? 'bot'
                            : page === 'skills'
                            ? 'puzzle'
                            : page === 'rules'
                            ? 'shield'
                            : 'link'
                        }
                        onPress={
                          page === 'connectors' ||
                          (page === 'rules' &&
                            (!canEditResource(x, userId) || x.required))
                            ? undefined
                            : () => onSelect(x.id)
                        }
                        trailing={
                          (page === 'rules' || page === 'skills') &&
                          !x.required &&
                          config ? (
                            <SettingsSwitch
                              testID={`resource-default-${x.id}`}
                              accessibilityLabel={t('uiX.defaultEnabledA11y', {
                                name: x.name,
                              })}
                              accessibilityHint={scopeHint}
                              value={
                                config.resourcePreferences.enabled[
                                  prefKey(x)
                                ] === true
                              }
                              disabled={saving}
                              onValueChange={v => changeDefault(prefKey(x), v)}
                            />
                          ) : null
                        }
                      />
                    ))}
                  </SettingsSection>
                )}
              />
            )
      }
      onRefresh={
        page === 'rules' ? refreshRules
          : resourceId ? detail.refresh : async () => { await Promise.all([query.refresh(), reviews.reload()]); }
      }
      refreshing={(resourceId ? detail.loading : query.loading) || (page === 'rules' && policy.loading)}
      description={
        [!resourceId && (page === 'skills' || page === 'rules') && scopeHint, page === 'rules' && policy.hint].filter(Boolean).join(' ')
      }
      footer={
        editRule && canEdit ? (
          <SettingsButton
            disabled={
              !policy.canWrite || saving ||
              !name.trim() ||
              !body.trim() ||
              (resourceId !== 'new' && (!detail.value || detail.loading || Boolean(detail.error)))
            }
            onPress={() => saveRule()}
          >
            <SettingsButton.Label>
              {saving ? t('resources.saving') : t('resources.save')}
            </SettingsButton.Label>
          </SettingsButton>
        ) : !resourceId && page === 'rules' ? (
          <SettingsButton disabled={!policy.canWrite} onPress={() => onSelect('new')}>
            <SettingsButton.Label>
              {t('resources.createPersonalRule')}
            </SettingsButton.Label>
          </SettingsButton>
        ) : undefined
      }
    >
      <QueryState
        loading={
          resourceId
            ? (detail.loading && !detail.value) || (!config && query.loading)
            : !mounted || (!config && query.loading)
        }
        error={
          saveError || (resourceId ? detail.error || query.error : query.error)
        }
        reload={resourceId ? detail.reload : query.refresh}
      />
      {!mounted ? null : editRule && canEdit ? (
        <SettingsSection label={t('resources.ruleContent')} padded>
          {editReview && <ReviewFeedback {...editReview} />}
          <SettingsField label={t('resources.nameField')}>
            <SettingsInput
              value={name}
              onChangeText={setName}
              editable={policy.canWrite && !saving}
            />
          </SettingsField>
          <SettingsField label={t('resources.contentField')}>
            <SettingsInput
              multiline
              value={body}
              onChangeText={setBody}
              editable={policy.canWrite && !saving}
              style={styles.editor}
            />
          </SettingsField>
        </SettingsSection>
      ) : resourceId ? (
        <>
          {detail.value && 'prompt' in detail.value ? (
            <>
              <SettingsSection label={t('resources.rolePrompt')} padded>
                <Markdown text={detail.value.prompt} />
              </SettingsSection>
              <SettingsSection label={t('resources.linkedSkills')} padded>
                <Text style={styles.text}>
                  {detail.value.skills.map(x => x.name).join('、') ||
                    t('resources.none')}
                </Text>
              </SettingsSection>
              <SettingsSection label={t('resources.rules')} padded>
                <Text style={styles.text}>
                  {detail.value.rules.map(x => x.name).join('、') ||
                    t('resources.none')}
                </Text>
              </SettingsSection>
            </>
          ) : detail.value && 'content' in detail.value ? (
            <SettingsSection label={t('resources.skillContent')} padded>
              <Markdown text={detail.value.content} />
            </SettingsSection>
          ) : detail.value && 'resource' in detail.value ? (
            <SettingsSection label={t('resources.ruleContent')} padded>
          {editReview && <ReviewFeedback {...editReview} />}
              <Text selectable style={styles.text}>
                {detail.value.resource.content}
              </Text>
            </SettingsSection>
          ) : null}
          {page === 'skills' && selected && config ? (
            <SettingsSection
              label={t('resources.defaultForNewTasks', { device: deviceName })}
            >
              <SettingsControlField
                testID="skill-detail-default"
                label={t('uiX.defaultEnabled')}
                description={t('uiX.defaultEnabledHint')}
                value={
                  selected.required ||
                  config.resourcePreferences.enabled[prefKey(selected)] === true
                }
                disabled={saving || selected.required}
                onValueChange={v => changeDefault(prefKey(selected), v)}
              />
            </SettingsSection>
          ) : null}
        </>
      ) : (
        <>
          <MissingDraftRows reviews={reviews} catalogIds={new Set(items.map(item => item.id))} />
          {config && !items.length && !reviews.inventory.size && !query.loading ? (
            <Text style={styles.messageText}>
              {t('c4.unavailable', { label: titles[page]() })}
            </Text>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}
function canEditResource(x: SettingsResource, userId?: string) {
  return x.ownership_type === 'user' && x.user?.id === userId;
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    list: { flex: 1 },
    message: { marginHorizontal: theme.gutter, gap: theme.space.sm },
    muted: { ...theme.typography.description, color: theme.color.textMuted },
    text: { ...theme.typography.body, color: theme.color.text },
    messageText: {
      margin: theme.gutter,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    editor: { minHeight: 180, textAlignVertical: 'top' },
  });
