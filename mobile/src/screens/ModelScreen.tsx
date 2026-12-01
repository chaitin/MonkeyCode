/**
 * [INPUT]: 依赖个人模型草稿查询。 依赖账号写入策略决定能否新建个人模型。 依赖 store/models 的服务端模型目录、主题 token 与 toast。
 * [OUTPUT]: 模型配置页：账号可用模型列表、个人模型编辑入口、添加模型入口。
 * [POS]: 设置页「模型配置」的下钻页；读写全部走控制面 HTTP，不依赖设备在线。
 * 目录行显示账号配置的默认思考档位，新建任务与会话分别选择模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React, { useCallback, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DraftFeedback } from '../ui/settings/ReviewFeedback';
import { MissingDraftRows, usePersonalInventory } from '../ui/settings/ResourceDrafts';
import { ResourceLoading } from '../ui/settings/ResourceLoading';
import { showToast } from '../ui/toast';
import {
  SettingsPressable,
  SettingsButton,
  SettingsListGroup,
} from '../ui/settings/controls';

import { groupModelsBySource, type RemoteModel } from '../api/models';
import { formatContextWindow as formatContext } from '../lib/model-text';
import { defaultEffortLabel } from '../session/models';
import { ModelIcon } from '../components/ModelIcon';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { useModelCatalog } from '../store/models';
import { useMemberResourceWritePolicy } from '../store/settings';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

/**
 * 模型行副标题，例如「200K 上下文 · 工具调用」。
 *
 * 分享来的模型在最后补一句「分享自 张三」：目录里既有自己的也有别人分享的，
 * 分组只说了「他人分享」，不写名字还得点进去才知道是谁的。
 */
export function modelSummary(model: RemoteModel): string {
  const parts = [
    model.modelId,
    t('model.context', { window: formatContext(model.contextWindow) }),
    t('model.toolCalls'),
  ].filter(Boolean);
  if (model.reasoning) parts.push(defaultEffortLabel(model.reasoning));
  if (model.supportsVision) parts.push(t('model.image'));
  if (!model.mine && model.ownership === 'user' && model.ownerName) {
    parts.push(t('model.sharedFrom', { owner: model.ownerName }));
  }
  return parts.join(' · ');
}

/**
 * 目录行的分组归属。
 *
 * 与 toModelOption 里推 source 的规则一致（系统 → system，个人且是我的 →
 * mine，其余个人 → shared），单独抽出来是因为这里处理的是 RemoteModel
 * 而不是 ModelOption，两边不能共用同一次类型转换。
 */
function sourceOf(model: RemoteModel): 'mine' | 'shared' | 'system' {
  if (model.ownership === 'system') return 'system';
  return model.mine ? 'mine' : 'shared';
}

export interface ModelScreenProps {
  onBack(): void;
  /** 添加个人模型 */
  onAdd(): void;
  /** 编辑自己的模型 */
  onEdit(modelId: string): void;
}

export function ModelScreen({
  onBack,
  onAdd,
  onEdit,
}: ModelScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const {
    models,
    loading,
    ready,
    error,
    reload,
    refresh: manualRefresh,
  } = useModelCatalog();

  const { canWrite, hint, loading: policyLoading, refresh: refreshPolicy } = useMemberResourceWritePolicy('model');
  const reviews = usePersonalInventory('model');
  const refreshDrafts = reviews.reload;
  const refresh = useCallback(async () => {
    await Promise.all([refreshPolicy(), refreshDrafts(), (manualRefresh ?? reload)()]).catch(issue =>
      showToast(
        issue instanceof Error ? issue.message : t('model.refreshFailed'),
      ),
    );
  }, [manualRefresh, reload, refreshPolicy, refreshDrafts]);

  const showEmpty = ready && models.length === 0 && !reviews.inventory.size;

  /*
    按来源分组。

    直接对 RemoteModel 分组而不是先转 ModelOption 再按 id 找回原对象：
    这里渲染的是目录行（要用 baseUrl、supportsReasoning 等字段），
    转一道既多一次 O(n²) 查找，又多一个「非空断言」的假保证。
  */
  const groupedModels = useMemo(
    () =>
      groupModelsBySource(
        models.map(model => ({ ...model, source: sourceOf(model) })),
      ),
    [models],
  );

  return (
    <SettingsPage
      title={t('model.title')}
      onBack={onBack}
      backTestID="models-back"
      onRefresh={refresh}
      refreshing={loading || policyLoading}
      description={hint || t('model.hint')}
      footer={
        <SettingsButton
          testID="models-add"
          accessibilityRole="button"
          accessibilityLabel={t('vx.addPersonalModel')}
          disabled={!canWrite}
          onPress={onAdd}
          style={({ pressed }) => [styles.add, pressed && styles.pressed]}
        >
          <Icon name="plus" size={16} color={theme.color.primaryForeground} />
          <SettingsButton.Label style={styles.addText}>
            {t('vx.addPersonalModel')}
          </SettingsButton.Label>
        </SettingsButton>
      }
    >
      <MissingDraftRows reviews={reviews} catalogIds={new Set(models.map(model => model.id))} />
      {models.length === 0 && (loading || !ready) ? (
        <SettingsSection label={t('model.available')} testID="models-section-list">
          <View style={styles.loadingBox} testID="models-loading">
            <ResourceLoading />
          </View>
        </SettingsSection>
      ) : showEmpty ? (
        <SettingsSection label={t('model.available')} testID="models-section-list">
          <View style={styles.empty} testID="models-empty">
            <Text style={styles.emptyText}>
              {error
                ? t('model.loadFailed')
                : t('model.empty')}
            </Text>
            {error ? <Text style={styles.emptyHint}>{error.code}</Text> : null}
            <SettingsPressable
              accessibilityRole="button"
              testID="models-retry"
              disabled={loading}
              onPress={refresh}
              style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
            >
              <Text style={styles.retryText}>{t('model.retry')}</Text>
            </SettingsPressable>
          </View>
        </SettingsSection>
      ) : (
        /*
            按「我的 → 他人分享 → 系统」分三张卡片。

            以前三组塞在一张卡里，靠组内小标题分隔：组头是卡内的灰色小字，
            和行标题挤在同一块白底上，读起来像「一张很长的列表被切开三次」。
            现在每组自成一张卡，组名提到卡片外，与设置页的「偏好 / 能力 / 关于」
            同一种版式，一眼能数出有几类模型。

            归属只靠组名表达：行尾再挂一枚「我的 / 分享 / 系统」的徽标
            是重复信息，十一行就有十一枚，右侧被徽标占满了。
          */
        groupedModels.map(group => (
          <SettingsSection
            key={group.source}
            label={group.title()}
            value={t('model.count', { count: group.models.length })}
            testID={`models-group-${group.source}`}
          >
            {group.models.map((model, index) => {
              const editable = model.mine;
              const draft = reviews.inventory.get(model.id);
              return (
                <SettingsListGroup.Item
                  key={model.id}
                  testID={`models-option-${model.id}`}
                  accessibilityRole={editable ? 'button' : undefined}
                  accessibilityLabel={draft?.status ? undefined :
                    editable
                      ? t('model.mineLabel', { name: model.displayName })
                      : model.displayName
                  }
                  disabled={!editable}
                  onPress={() => onEdit(model.id)}
                  style={({ pressed }) => [
                    styles.modelRow,
                    index > 0 && styles.rowDivider,
                    pressed && editable && styles.modelRowPressed,
                  ]}
                >
                  <SettingsListGroup.ItemPrefix>
                    <ModelIcon
                      modelId={model.modelId}
                      displayName={model.displayName}
                      size={40}
                    />
                  </SettingsListGroup.ItemPrefix>
                  <SettingsListGroup.ItemContent style={styles.modelBody}>
                    <SettingsListGroup.ItemTitle
                      numberOfLines={1}
                      style={styles.modelName}
                    >
                      {model.displayName}
                    </SettingsListGroup.ItemTitle>
                    <SettingsListGroup.ItemDescription style={styles.modelMeta}>
                      {modelSummary(model)}
                    </SettingsListGroup.ItemDescription>
                    <DraftFeedback draft={draft} name={model.displayName} />
                  </SettingsListGroup.ItemContent>
                  {editable ? (
                    <Icon
                      name="chevron-right"
                      size={12}
                      color={theme.color.textFaint}
                    />
                  ) : null}
                </SettingsListGroup.Item>
              );
            })}
          </SettingsSection>
        ))
      )}

      {error && models.length > 0 ? (
        <Text style={styles.hint}>{t('model.staleNote')}</Text>
      ) : null}
    </SettingsPage>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },

    body: { paddingTop: theme.space.sm },

    /*
      分组头：组名 + 条数。

      放在 SettingsSection 内部、行之上，与任务列表的「今天 / 昨天」同一套
      视觉语言：小号大写间距的字 + 等宽计数，用户不必读徽标就知道自己在哪一组。
    */
    /* 模型行 */
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap - 2,
      minHeight: 64 * theme.scale,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.gap,
    },
    rowDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    modelRowPressed: { backgroundColor: theme.color.cardPressed },
    modelBody: { flex: 1, minWidth: 0 },
    modelName: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    modelMeta: {
      marginTop: 2,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    /* 空态与加载 */
    empty: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.lg,
    },
    emptyText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    emptyHint: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },
    loadingBox: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.lg,
    },
    retry: {
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.xs + 2,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    retryText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    hint: {
      marginTop: theme.space.sm,
      paddingHorizontal: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textFaint,
    },

    /* 添加入口 */
    add: {
      marginTop: 0,
      marginHorizontal: 0,
      height: Math.max(48, theme.pillHeight),
      backgroundColor: theme.color.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      borderRadius: 14 * theme.scale,
      borderWidth: theme.hairline,
      borderColor: theme.color.primary,
    },
    addText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },

    foot: {
      marginTop: theme.space.lg,
      paddingHorizontal: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textFaint,
    },

    pressed: { opacity: 0.7 },
  });

export default ModelScreen;
