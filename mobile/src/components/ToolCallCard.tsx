/**
 * [INPUT]: 依赖 src/types 的 ToolCallDetail、Icon 与 theme token。
 * [OUTPUT]: 工具调用行：状态图标 + 工具名（mono）+ 参数摘要 + 状态文案 + 耗时；点开看完整参数与输出。
 * [POS]: 助手消息里聚合块中的一行；详情数据由 store 归一后传入。
 * [PROTOCOL]: 折叠规格见 docs/IMPLEMENTATION-PLAN.md 13.3 的 tool_call 行。
 */

import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { Icon } from '../ui/Icon';
import type { ToolCallDetail } from '../types';

/** 状态 → 文案。每行都带文字，图标本身对读屏用户不可见。 */
const STATUS_TEXT: Record<ToolCallDetail['status'], string> = {
  pending: '等待中',
  in_progress: '运行中',
  completed: '完成',
  failed: '失败',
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
    return <Icon name="check" size={11} color={theme.color.success} strokeWidth={1.8} />;
  }
  if (status === 'failed') {
    return <Icon name="close" size={10} color={theme.color.danger} strokeWidth={1.8} />;
  }
  // 运行中与等待中都画成空心点：不引动画，避免长列表里几十个旋转同时跑
  return <View style={[styles.statusDot, { borderColor: theme.color.warning }]} />;
}

/** 参数与输出的序列化：字符串原样，其余 JSON 化，超长截断避免撑爆屏幕。 */
export function previewValue(value: unknown, maxLength = 2000): string {
  if (value === undefined || value === null || value === '') return '';
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** 参数摘要压成单行：换行与连续空白折成一个空格，配合 numberOfLines={1} 省略。 */
function inlineSummary(value: unknown): string {
  const text = previewValue(value, 240);
  if (!text) return '';
  return text.replace(/\s+/g, ' ').trim();
}

export interface ToolCallCardProps {
  detail: ToolCallDetail;
  /** 单次调用耗时；协议目前不下发，有值时显示在行尾 */
  durationMs?: number;
}

export function ToolCallCard({
  detail,
  durationMs,
}: ToolCallCardProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded(value => !value), []);

  const summary = inlineSummary(detail.input);
  const input = previewValue(detail.input);
  const output = detail.output ?? '';
  const hasDetail = Boolean(input || output);

  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={`${detail.name}，${STATUS_TEXT[detail.status]}`}
      testID={`tool-call-${detail.id}`}
      onPress={hasDetail ? toggle : undefined}
      style={styles.row}>
      <View style={styles.head}>
        <View style={styles.icon}>
          <StatusIcon status={detail.status} />
        </View>
        <Text numberOfLines={1} style={styles.name}>
          {detail.title || detail.name}
        </Text>
        {summary ? (
          <Text numberOfLines={1} style={styles.arg}>
            {summary}
          </Text>
        ) : null}
        <Text style={styles.status}>{STATUS_TEXT[detail.status]}</Text>
        {durationMs !== undefined ? (
          <Text style={styles.duration}>{`${Math.max(1, Math.round(durationMs / 1000))}s`}</Text>
        ) : null}
      </View>

      {expanded && hasDetail ? (
        <View style={styles.detail}>
          {input ? (
            <>
              <Text style={styles.label}>参数</Text>
              <Text style={styles.mono} selectable>
                {input}
              </Text>
            </>
          ) : null}
          {output ? (
            <>
              <Text style={styles.label}>输出</Text>
              <Text style={styles.mono} selectable>
                {output}
              </Text>
            </>
          ) : null}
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
    icon: { width: 12, alignItems: 'center' },
    name: {
      flexShrink: 0,
      maxWidth: '45%',
      fontFamily: monoFont,
      fontSize: theme.font.micro + 0.5,
      color: theme.color.textSecondary,
    },
    arg: {
      flex: 1,
      fontFamily: monoFont,
      fontSize: theme.font.micro + 0.5,
      color: theme.color.textMuted,
    },
    status: {
      marginLeft: 'auto',
      fontSize: theme.font.micro,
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
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      color: theme.color.textFaint,
    },
    detail: {
      marginTop: theme.space.sm,
      paddingLeft: theme.space.md,
    },
    label: {
      fontSize: theme.font.micro,
      color: theme.color.textMuted,
      marginTop: theme.space.xs,
    },
    mono: {
      fontFamily: monoFont,
      fontSize: theme.font.caption,
      lineHeight: theme.font.caption + 7,
      color: theme.color.textSecondary,
    },
  });

export default ToolCallCard;
