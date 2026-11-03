/**
 * [INPUT]: 依赖可选模型列表、分组规则、ModelIcon 与主题 token。
 * [OUTPUT]: 模型选择弹层的内容（头部 + 分组卡片 + 右侧打勾）。
 * [POS]: 原生栈里的 `sheet` 路由内容之一（T27）；由 App 按 store/sheets 的请求渲染。
 * [PROTOCOL]:
 *   - 不再自带 Modal/动画：进出场由 native-stack 的 formSheet 负责。
 *   - 关闭走 `onClose`（App 会 pop 路由），因此点选后先 onSelect 再 onClose，
 *     不能直接清空请求——那样退场动画里会变成空白。
 */

import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { groupModelsBySource } from '../api/models';
import { formatContextWindow } from '../lib/model-text';
import type { ModelOption } from '../session/models';
import { Icon } from '../ui/Icon';
import { monoFont, type Theme } from '../ui/theme';
import { useBottomInset } from '../ui/keyboard';
import { useReportSheetHeight } from '../ui/sheet-height';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { ModelIcon } from './ModelIcon';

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
  // 面板贴底，必须让出机器导航栏高度
  const bottomInset = useBottomInset();
  /*
    自然高度 = 头部 + 列表内容。

    外层弹层面板要「内容多高就多高、最多 60% 屏高」，但 ScrollView 在
    自动高度的父级里量不出高度（实测面板被压成 0.33dp），只能由内容自己报。
  */
  const reportHeight = useReportSheetHeight();
  const [headHeight, setHeadHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  useEffect(() => {
    if (headHeight <= 0 || contentHeight <= 0) return;
    reportHeight(headHeight + contentHeight);
  }, [contentHeight, headHeight, reportHeight]);

  return (
    <View style={styles.panel} testID="model-picker-sheet">
      <View style={styles.head} onLayout={event => setHeadHeight(event.nativeEvent.layout.height)}>
        <View style={styles.headText}>
          <Text style={styles.title}>选择模型</Text>
          <Text style={styles.description}>
            只影响当前会话，不改变账号默认模型。
          </Text>
        </View>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel="关闭"
          testID="model-picker-close"
          hitSlop={8}
          onPress={onClose}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <Icon name="close" size={14} color={theme.color.textMuted} />
        </HapticPressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollBody,
          { paddingBottom: theme.space.lg + bottomInset },
        ]}
        onContentSizeChange={(_w, h) => setContentHeight(h)}
        keyboardShouldPersistTaps="handled">
        {loading && models.length === 0 ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={theme.color.textMuted} />
            <Text style={styles.empty}>正在读取模型目录…</Text>
          </View>
        ) : null}

        {models.length === 0 && !loading ? (
          <Text style={styles.empty} testID="model-picker-empty">
            没有可用模型。可在 设置 → 模型配置 里添加个人模型。
          </Text>
        ) : null}

        {/*
          按「我的 → 他人分享 → 系统」分组，与设置里的模型列表同一口径。
          分组卡片的形态照设备弹窗：组标题 + 圆角卡片 + 行分隔线 + 右侧打勾。
        */}
        {groupModelsBySource(models).map(group => (
          <View
            key={group.source}
            style={styles.groupBlock}
            testID={`model-picker-group-${group.source}`}>
            <View style={styles.groupLabel}>
              <Text style={styles.groupTitle}>{group.title}</Text>
              <Text style={styles.groupCount}>{group.models.length}</Text>
            </View>

            <View style={styles.group}>
              {group.models.map((model, index) => {
                const active = model.id === current;
                const meta = `上下文 ${formatContextWindow(
                  model.contextWindow,
                )}${model.supportsVision ? ' · 支持图片' : ''}`;
                return (
                  <HapticPressable
                    key={model.id}
                    accessibilityRole="radio"
                    accessibilityLabel={
                      active
                        ? `${model.displayName}（当前）`
                        : `切换到 ${model.displayName}`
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
                    ]}>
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
                        testID={`model-picker-shared-by-${model.id}`}>
                        分享自 {model.ownerName}
                      </Text>
                    ) : null}

                    <View style={[styles.radio, active && styles.radioCurrent]}>
                      {active ? (
                        <Icon
                          name="check"
                          size={11}
                          color={theme.color.primaryForeground}
                        />
                      ) : null}
                    </View>
                  </HapticPressable>
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    /* 面板由原生 sheet 承载，这里只负责内容铺满并留出圆角 */
    // 与 DeviceSheet 同因：basis 0 会在自动高度容器里把面板压没
    panel: { flexShrink: 1 },
    head: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.gap,
      paddingTop: theme.space.md - 2,
      paddingHorizontal: theme.space.md + 4,
      paddingBottom: theme.space.gap,
    },
    headText: { flex: 1 },
    title: {
      fontSize: theme.font.title,
      fontWeight: theme.weight.semibold,
      letterSpacing: -0.4,
      color: theme.color.text,
    },
    description: {
      marginTop: theme.space.xs + 1,
      fontSize: theme.font.tiny,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textMuted,
    },
    close: {
      alignItems: 'center',
      justifyContent: 'center',
      width: 30,
      height: 30,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgPressed,
    },
    scroll: { flexShrink: 1 },
    scrollBody: { paddingHorizontal: theme.space.gap + 2 },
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
      fontSize: theme.font.caption,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textMuted,
    },
    groupBlock: { marginBottom: theme.space.md },
    groupLabel: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingTop: theme.space.sm + 2,
      paddingHorizontal: theme.space.sm - 2,
      paddingBottom: theme.space.sm,
    },
    groupTitle: {
      fontSize: theme.font.micro,
      fontWeight: theme.weight.medium,
      letterSpacing: 0.7,
      color: theme.color.textMuted,
    },
    groupCount: {
      fontFamily: monoFont,
      fontSize: theme.font.micro,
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
      padding: theme.space.gap + 1,
    },
    rowDivider: {
      borderTopWidth: theme.hairline,
      borderTopColor: theme.color.border,
    },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    body: { flex: 1 },
    name: {
      fontSize: theme.font.rowTitle,
      fontWeight: theme.weight.medium,
      letterSpacing: -0.15,
      color: theme.color.text,
    },
    metaText: {
      marginTop: 3,
      fontSize: theme.font.meta,
      color: theme.color.textMuted,
    },
    sharedBy: {
      flexShrink: 1,
      maxWidth: '42%',
      fontSize: theme.font.micro,
      color: theme.color.textFaint,
      textAlign: 'right',
    },
    radio: {
      alignItems: 'center',
      justifyContent: 'center',
      width: 19,
      height: 19,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline * 1.5,
      borderColor: theme.color.borderStrong,
      backgroundColor: 'transparent',
    },
    radioCurrent: {
      borderColor: 'transparent',
      backgroundColor: theme.color.primary,
    },
    pressed: { opacity: 0.7 },
  });
