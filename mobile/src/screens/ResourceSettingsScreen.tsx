/** Resource catalogs and defaults, built entirely from shared HeroUI settings controls. */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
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
import { useSettingsConfig, invalidateSettingsConfig } from '../store/settings';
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
import { useResourceDetail } from '../store/resource-details';
import {
  settingsResourceLists,
  groupSettingsResources,
  resourceSubtitle,
  type ResourcePage,
} from '../lib/settings-resources';

export type { ResourcePage } from '../lib/settings-resources';
const titles: Record<ResourcePage, string> = {
  experts: '专家',
  skills: '技能',
  rules: '规则',
  connectors: '连接器',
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
                showToast(e instanceof Error ? e.message : '读取失败，请重试'),
              )
            }
          >
            <SettingsButton.Label>重试</SettingsButton.Label>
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
  const lists = config ? settingsResourceLists(config) : null;
  const items = lists?.[page] || [];
  const groups = groupSettingsResources(items, userId);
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
        content: [localSkill.description, '本机技能正文请在电脑端查看。']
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
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  useEffect(() => {
    if (page === 'rules' && detail.value && 'resource' in detail.value) {
      setName(detail.value.resource.name);
      setBody(detail.value.resource.content);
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
      setSaveError(e instanceof Error ? e.message : '保存失败');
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
    if (saving || !canEdit || !name.trim() || !body.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const existing =
        detail.value && 'resource' in detail.value ? detail.value : null;
      if (resourceId !== 'new' && !existing)
        throw new Error('请先读取规则的最新版本');
      await requestSettings(
        machineId,
        '_monkeyai/resources/save',
        {
          kind: 'rule',
          input: { name: name.trim(), content: body },
          ...(existing ? { id: resourceId, etag: existing.etag } : {}),
        },
        true,
      );
      showToast('规则已保存');
      invalidateSettingsConfig();
      onBack();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };
  const prefKey = (x: SettingsResource) =>
    page === 'rules' ? `rule/server/${x.id}` : x.resourceId || x.id;
  const scopeHint =
    page === 'rules'
      ? `每个规则右侧的开关用于控制这条规则在现在连接的设备 ${deviceName} 是否默认启用。仅对这台设备的新任务生效。`
      : `每个技能右侧的开关用于控制这个技能在现在连接的设备 ${deviceName} 是否默认启用。仅对这台设备的新任务生效。`;
  return (
    <SettingsPage
      title={
        resourceId
          ? editRule
            ? resourceId === 'new'
              ? '创建规则'
              : '编辑规则'
            : selected?.name || titles[page]
          : titles[page]
      }
      onBack={onBack}
      backTestID="resources-back"
      onRefresh={
        !resourceId ? query.refresh : editRule ? undefined : detail.refresh
      }
      refreshing={resourceId ? detail.loading : query.loading}
      description={
        !resourceId && (page === 'skills' || page === 'rules')
          ? scopeHint
          : undefined
      }
      footer={
        editRule && canEdit ? (
          <SettingsButton
            disabled={
              saving ||
              !name.trim() ||
              !body.trim() ||
              (resourceId !== 'new' && !detail.value)
            }
            onPress={() => saveRule()}
          >
            <SettingsButton.Label>
              {saving ? '正在保存…' : '保存'}
            </SettingsButton.Label>
          </SettingsButton>
        ) : !resourceId && page === 'rules' ? (
          <SettingsButton onPress={() => onSelect('new')}>
            <SettingsButton.Label>创建个人规则</SettingsButton.Label>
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
        <SettingsSection label="规则内容" padded>
          <SettingsField label="名称">
            <SettingsInput
              value={name}
              onChangeText={setName}
              editable={!saving}
            />
          </SettingsField>
          <SettingsField label="内容">
            <SettingsInput
              multiline
              value={body}
              onChangeText={setBody}
              editable={!saving}
              style={styles.editor}
            />
          </SettingsField>
        </SettingsSection>
      ) : resourceId ? (
        <>
          {detail.value && 'prompt' in detail.value ? (
            <>
              <SettingsSection label="角色设定" padded>
                <Markdown text={detail.value.prompt} />
              </SettingsSection>
              <SettingsSection label="关联技能" padded>
                <Text style={styles.text}>
                  {detail.value.skills.map(x => x.name).join('、') || '无'}
                </Text>
              </SettingsSection>
              <SettingsSection label="规则" padded>
                <Text style={styles.text}>
                  {detail.value.rules.map(x => x.name).join('、') || '无'}
                </Text>
              </SettingsSection>
            </>
          ) : detail.value && 'content' in detail.value ? (
            <SettingsSection label="技能说明" padded>
              <Markdown text={detail.value.content} />
            </SettingsSection>
          ) : detail.value && 'resource' in detail.value ? (
            <SettingsSection label="规则内容" padded>
              <Text selectable style={styles.text}>
                {detail.value.resource.content}
              </Text>
            </SettingsSection>
          ) : null}
          {page === 'skills' && selected && config ? (
            <SettingsSection label={`新任务默认启用 · ${deviceName}`}>
              <SettingsControlField
                testID="skill-detail-default"
                label="默认启用"
                description="仅用于这台执行设备的新任务"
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
          {groups.map(group => (
            <SettingsSection
              key={group.source}
              label={group.title}
              value={`${group.items.length} 个`}
              testID={`resources-group-${group.source}`}
            >
              {group.items.map(x => (
                <SettingsRow
                  key={x.id}
                  label={x.name}
                  subtitle={resourceSubtitle(x, userId)}
                  subtitleLines={page === 'skills' ? 1 : undefined}
                  testID={`resource-row-${x.id}`}
                  value={x.required ? '必选' : undefined}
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
                        accessibilityLabel={`${x.name} 新任务默认启用`}
                        accessibilityHint={scopeHint}
                        value={
                          config.resourcePreferences.enabled[prefKey(x)] === true
                        }
                        disabled={saving}
                        onValueChange={v => changeDefault(prefKey(x), v)}
                      />
                    ) : null
                  }
                />
              ))}
            </SettingsSection>
          ))}
          {config && !items.length && !query.loading ? (
            <Text style={styles.messageText}>暂无可用{titles[page]}</Text>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}
function canEditResource(x: SettingsResource, userId?: string) {
  return x.ownership_type === 'user' && x.user?.id === userId;
}
const makeStyles = (t: Theme) =>
  StyleSheet.create({
    message: { marginHorizontal: t.gutter, gap: t.space.sm },
    muted: { ...t.typography.description, color: t.color.textMuted },
    text: { ...t.typography.body, color: t.color.text },
    messageText: {
      margin: t.gutter,
      ...t.typography.description,
      color: t.color.textMuted,
    },
    editor: { minHeight: 180, textAlignVertical: 'top' },
  });
