/**
 * [INPUT]: 依赖可选模型列表、分组规则、ModelIcon 与主题 token。
 * [OUTPUT]: 模型选择弹层的内容（头部 + 分组卡片 + 右侧打勾）。
 * [POS]: 原生栈里的 `sheet` 路由内容之一（T27）；由 App 按 store/sheets 的请求渲染。
 * 选择器展示当前目录声明的模型默认档。
 *   - 不再自带 Modal/动画：进出场由 native-stack 的 formSheet 负责。
 *   - 关闭走 `onClose`（App 会 pop 路由），因此点选后先 onSelect 再 onClose，
 *     不能直接清空请求——那样退场动画里会变成空白。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { groupModelsBySource } from '../api/models';
import { formatContextWindow } from '../lib/model-text';
import { defaultEffortLabel, type ModelOption } from '../session/models';
import { type Theme } from '../ui/theme';
import { SheetContent } from './SheetContent';
import { SheetSelectionIndicator } from './SheetControls';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { ModelIcon } from './ModelIcon';
import { t } from '../i18n';

export interface ModelSheetProps {
  current: string | null;
  models: ModelOption[];
  loading: boolean;
  onSelect(modelId: string): void;
  onClose(): void;
}

export function ModelSheet({
  current,
  models,
  loading,
  onSelect,
  onClose,
}: ModelSheetProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const groups = groupModelsBySource(models);
  return (
    <SheetContent
      testID="model-picker-sheet"
      title={t('c3.chooseModel')}
      description={t('vx.onlyThisSession')}
      scrollToBottomEdge
      closeTestID="model-picker-close"
      onClose={onClose}
    >
      {loading && models.length === 0 ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={theme.color.textMuted} />
          <Text style={styles.empty}>{t('c3.loadingModels')}</Text>
        </View>
      ) : null}

      {models.length === 0 && !loading ? (
        <Text style={styles.empty} testID="model-picker-empty">
          {t('vx.noModelsHint')}
        </Text>
      ) : null}

      {/*
          按「我的 → 他人分享 → 系统」分组，与设置里的模型列表同一口径。
          分组卡片的形态照设备弹窗：组标题 + 圆角卡片 + 分组留白 + 右侧打勾。
        */}
      {groups.map((group, groupIndex) => (
        <View
          key={group.source}
          style={[
            styles.groupBlock,
            groupIndex === groups.length - 1 && styles.lastGroup,
          ]}
          testID={`model-picker-group-${group.source}`}
        >
          <View style={styles.groupLabel}>
            <Text style={styles.groupTitle}>{group.title()}</Text>
            <Text style={styles.groupCount}>{group.models.length}</Text>
          </View>

          <View style={styles.group}>
            {group.models.map((model, index) => {
              const active = model.id === current;
              const meta =
                t('c3.modelContext', {
                  window: formatContextWindow(model.contextWindow),
                }) +
                (model.supportsVision ? t('c3.visionSupported') : '') +
                (model.reasoning ? ' · ' + defaultEffortLabel(model.reasoning) : '');
              return (
                <HapticPressable
                  key={model.id}
                  accessibilityRole="radio"
                  accessibilityLabel={
                    active
                      ? t('c3.currentModel', { name: model.displayName })
                      : t('c3.switchToModel', { name: model.displayName })
                  }
                  accessibilityState={{ selected: active }}
                  testID={`model-picker-item-${model.id}`}
                  onPress={() => {
                    // 选中项不必再写一遍；关闭交给原生 sheet 的退场动画
                    if (!active) onSelect(model.id);
                    onClose();
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    index > 0 && styles.rowDivider,
                    pressed && styles.rowPressed,
                  ]}
                >
                  <ModelIcon
                    modelId={model.upstreamModelId}
                    displayName={model.displayName}
                    size={34}
                  />

                  <View style={styles.body}>
                    <Text numberOfLines={1} style={styles.name}>
                      {model.displayName}
                    </Text>
                    <Text numberOfLines={1} style={styles.metaText}>
                      {meta}
                    </Text>
                  </View>

                  {/*
                      分享人放在行末（打勾之前），不塞进副标题：
                      名称和上下文已经占满一行，拼进去会被挤掉，
                      而「这是谁的模型」是整行最右对齐的一条信息。
                    */}
                  {model.source === 'shared' && model.ownerName ? (
                    <Text
                      numberOfLines={1}
                      style={styles.sharedBy}
                      testID={`model-picker-shared-by-${model.id}`}
                    >
                      {t('vx.sharedFrom')} {model.ownerName}
                    </Text>
                  ) : null}

                  <SheetSelectionIndicator
                    selected={active}
                    checkTestID={`model-picker-check-${model.id}`}
                  />
                </HapticPressable>
              );
            })}
          </View>
        </View>
      ))}
    </SheetContent>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    loadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.lg,
    },
    empty: {
      paddingHorizontal: theme.space.xs,
      paddingVertical: theme.space.lg,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    groupBlock: { marginBottom: theme.space.gap },
    lastGroup: { marginBottom: 0 },
    groupLabel: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingTop: theme.space.sm,
      paddingHorizontal: theme.space.sm - 2,
      paddingBottom: theme.space.sm - theme.space.xxs,
    },
    groupTitle: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    groupCount: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    group: {
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.card,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap - 1,
      minHeight: 54,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm + theme.space.xxs,
    },
    rowDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    body: { flex: 1 },
    name: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    metaText: {
      marginTop: 3,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    sharedBy: {
      flexShrink: 1,
      maxWidth: '42%',
      ...theme.typography.caption,
      color: theme.color.textFaint,
      textAlign: 'right',
    },
  });
