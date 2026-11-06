/**
 * [INPUT]: 依赖 src/types 的 ToolCallDetail、Icon 与 theme token。
 * [OUTPUT]: 工具调用行：状态图标、可读标题与合并次数；仅有 payload 格式化信息且比标题有新增内容时可展开，只有运行中显示已用时间。
 * [POS]: 助手消息里聚合块中的一行；详情数据由 store 归一后传入。
 * [PROTOCOL]: 折叠规格见 docs/IMPLEMENTATION-PLAN.md 13.3 的 tool_call 行。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { Icon } from '../ui/Icon';
import type { ToolCallDetail } from '../types';
import {
  toolCallInformation,
  toolKind,
  shortToolDuration,
  toolRowLabel,
  toolStatus,
  type ToolKind,
} from '../lib/tool-presentation';
import type { IconName } from '../ui/Icon';

/** 状态 → 文案。每行都带文字，图标本身对读屏用户不可见。 */
const STATUS_TEXT: Record<ToolCallDetail['status'], string> = {
  pending: '等待中',
  in_progress: '运行中',
  completed: '完成',
  failed: '失败',
};

/**
 * 工具类别对应的图标（T20）。
 *
 * 与桌面端 toolActionIcons 同一套分类，只是换成手机端已注册的 Lucide 名称。
 * 行首给的是「这是什么工具」，状态仍由右侧的对勾 / 空心点 / 叉表达。
 */
const TOOL_KIND_ICON: Record<ToolKind, IconName> = {
  command: 'square-terminal',
  read: 'file',
  edit: 'pencil',
  search: 'search',
  web: 'globe',
  code: 'code',
  image: 'image',
  skill: 'sparkle',
  other: 'wrench',
};

/**
 * 状态图标：完成=对勾（绿）、运行中/等待中=空心点（橙）、失败=叉（红）。
 * 颜色直接取自语义色，与原型 .ic.ok / .ic.run 对齐。
 */
function StatusIcon({
  status,
}: {
  status: ToolCallDetail['status'];
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  if (status === 'completed') {
    return (
      <Icon
        name="check"
        size={11}
        color={theme.color.success}
        strokeWidth={1.8}
      />
    );
  }
  if (status === 'failed') {
    return (
      <Icon
        name="close"
        size={10}
        color={theme.color.danger}
        strokeWidth={1.8}
      />
    );
  }
  // 运行中与等待中都画成空心点：不引动画，避免长列表里几十个旋转同时跑
  return (
    <View style={[styles.statusDot, { borderColor: theme.color.warning }]} />
  );
}

export interface ToolCallCardProps {
  detail: ToolCallDetail;
  groupedCalls?: readonly ToolCallDetail[];
  durationMs?: number;
  isLive?: boolean;
}

export function ToolCallCard({
  detail,
  groupedCalls,
  durationMs,
  isLive = true,
}: ToolCallCardProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);
  const toggle = useCallback(() => setExpanded(value => !value), []);
  const calls = groupedCalls ?? [detail];
  const label = toolRowLabel(detail);
  const information = calls.flatMap(call => {
    const text = toolCallInformation(call, label);
    return text ? [{ id: call.id, text }] : [];
  });
  const canExpand = information.length > 0;
  useEffect(() => {
    if (!canExpand) setExpanded(false);
  }, [canExpand]);
  const status = toolStatus(detail);
  const starts = calls
    .map(call => call.startedAt)
    .filter((at): at is number => typeof at === 'number' && at > 0);
  const startedAt = starts.length ? Math.min(...starts) : undefined;
  useEffect(() => {
    if (
      !isLive ||
      status !== 'in_progress' ||
      startedAt === undefined ||
      durationMs !== undefined
    )
      return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isLive, status, startedAt, durationMs]);
  const elapsed =
    isLive && status === 'in_progress'
      ? durationMs ??
        (startedAt === undefined ? undefined : Math.max(0, now - startedAt))
      : undefined;

  return (
    <HapticPressable
      accessibilityRole={canExpand ? 'button' : 'text'}
      accessibilityState={canExpand ? { expanded } : undefined}
      accessibilityLabel={`${label}，${STATUS_TEXT[status]}${
        calls.length > 1 ? `，${calls.length} 次调用` : ''
      }`}
      testID={`tool-call-${detail.id}`}
      disabled={!canExpand}
      onPress={canExpand ? toggle : undefined}
      style={styles.row}
    >
      <View style={styles.head}>
        <View style={styles.kind}>
          <Icon
            name={TOOL_KIND_ICON[toolKind(detail.name)]}
            size={12}
            color={theme.color.textMuted}
            strokeWidth={1.6}
          />
        </View>
        <View style={styles.icon}>
          <StatusIcon status={status} />
        </View>
        <Text numberOfLines={1} style={styles.description}>
          {label}
        </Text>
        {calls.length > 1 ? (
          <Text style={styles.status}>{`×${calls.length}`}</Text>
        ) : null}
        {status === 'pending' || status === 'failed' ? (
          <Text style={styles.status}>{STATUS_TEXT[status]}</Text>
        ) : null}
        {elapsed !== undefined ? (
          <Text style={styles.duration}>{`已用 ${shortToolDuration(
            elapsed,
          )}`}</Text>
        ) : null}
      </View>
      {expanded && canExpand ? (
        <View
          style={styles.detail}
          testID={`tool-call-information-${detail.id}`}
        >
          {information.map(item => (
            <Text key={item.id} style={styles.action} selectable>
              {item.text}
            </Text>
          ))}
        </View>
      ) : null}
    </HapticPressable>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      paddingVertical: theme.space.xs,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
    },
    kind: { width: 14, alignItems: 'center' },
    icon: { width: 12, alignItems: 'center' },
    description: {
      flex: 1,
      minWidth: 0,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    status: {
      marginLeft: 'auto',
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    statusDot: {
      width: 9,
      height: 9,
      borderRadius: 5,
      borderWidth: 1.5,
      backgroundColor: 'transparent',
    },
    duration: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    detail: {
      marginTop: theme.space.sm,
      paddingLeft: theme.space.md,
    },
    action: {
      marginBottom: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
  });

export default ToolCallCard;
