/**
 * [INPUT]: 依赖主题 token、PlanEntry 列表与 IconGlyph。
 * [OUTPUT]: 任务清单卡片：逐条显示状态图标与内容，可折叠。
 * [POS]: 长任务进度展示；缺了它用户看不到「做到第几步」。
 * [PROTOCOL]: ACP Plan 结构 { entries: [{content, status, priority}] }。
 */

import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { PlanEntry } from '../types';
import type { Theme } from '../ui/theme';
import { IconGlyph, type GlyphName } from '../ui/IconGlyph';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface PlanCardProps {
  entries: PlanEntry[];
}

/** 状态 → 图标与颜色。ACP 的 status 原值可能是 pending/in_progress/completed/cancelled。 */
function marker(
  status: string,
  theme: Theme,
): { glyph: GlyphName; color: string } {
  switch (status) {
    case 'completed':
      return { glyph: 'check', color: theme.color.online };
    case 'in_progress':
      return { glyph: 'disc', color: theme.color.primary };
    case 'cancelled':
      return { glyph: 'close', color: theme.color.textMuted };
    default:
      return { glyph: 'circle', color: theme.color.textMuted };
  }
}

export function PlanCard({ entries }: PlanCardProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 计划通常 3–8 条，默认展开；条数多时折叠，避免挤掉对话
  const [expanded, setExpanded] = useState(entries.length <= 8);
  if (entries.length === 0) return null;

  const done = entries.filter(entry => entry.status === 'completed').length;
  const visible = expanded ? entries : entries.slice(0, 3);

  return (
    <View style={styles.card} testID="chat-plan">
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={expanded ? '收起任务清单' : '展开任务清单'}
        testID="chat-plan-toggle"
        onPress={() => setExpanded(prev => !prev)}
        style={styles.header}
      >
        <Text style={styles.title}>任务清单</Text>
        <Text style={styles.progress}>
          {done}/{entries.length}
        </Text>
        <View style={styles.chevron}>
          <IconGlyph
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={theme.color.textMuted}
          />
        </View>
      </HapticPressable>

      {visible.map((entry, index) => {
        const { glyph, color } = marker(entry.status, theme);
        const finished =
          entry.status === 'completed' || entry.status === 'cancelled';
        return (
          <View key={`${entry.content}-${index}`} style={styles.row}>
            <View style={styles.marker}>
              <IconGlyph name={glyph} size={11} color={color} />
            </View>
            <Text
              style={[styles.content, finished && styles.contentDone]}
              numberOfLines={expanded ? undefined : 1}
            >
              {entry.content}
            </Text>
          </View>
        );
      })}

      {!expanded && entries.length > 3 ? (
        <Text style={styles.more}>还有 {entries.length - 3} 项…</Text>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginHorizontal: theme.space.md,
      marginBottom: theme.space.md,
      padding: theme.space.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.card,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.space.sm,
    },
    title: {
      flex: 1,
      ...theme.typography.section,
      color: theme.color.textSecondary,
    },
    progress: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      marginRight: theme.space.sm,
    },
    // 图标槽：给字形一个稳定的落脚点，免得行高被字体的上下留白改掉
    chevron: { width: 14, height: 14, justifyContent: 'center' },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingVertical: 3,
    },
    // 图标槽的宽度与行高固定：图标换字形时正文起始位置不会跳动
    marker: {
      width: 18,
      height: 22,
      justifyContent: 'center',
    },
    content: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.text,
    },
    contentDone: {
      color: theme.color.textMuted,
      textDecorationLine: 'line-through',
    },
    more: {
      marginTop: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });

export interface CompactionNoticeProps {
  compaction: { kind: string; tokensSaved?: number };
}

/** 压缩种类 → 中文。未知种类原样显示，不要吞掉信息。 */
const COMPACTION_TEXT: Record<string, string> = {
  manual: '已手动压缩上下文',
  auto: '已自动压缩上下文',
  context_overflow: '上下文超出上限，已自动压缩',
  local_fallback: '已用本地规则压缩上下文',
};

/**
 * 上下文压缩提示。
 *
 * 缺了它，历史会突然变短而没有任何解释，看起来像消息丢了。
 */
export function CompactionNotice({
  compaction,
}: CompactionNoticeProps): React.JSX.Element {
  const noticeStyles = useStyles(makeNoticeStyles);
  const label =
    COMPACTION_TEXT[compaction.kind] ?? `已压缩上下文（${compaction.kind}）`;
  const saved =
    typeof compaction.tokensSaved === 'number' && compaction.tokensSaved > 0
      ? `，节省 ${compaction.tokensSaved.toLocaleString()} tokens`
      : '';
  return (
    <View style={noticeStyles.wrap} testID="chat-compaction">
      <Text style={noticeStyles.text}>
        {label}
        {saved}
      </Text>
    </View>
  );
}

const makeNoticeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: {
      marginHorizontal: theme.space.md,
      marginBottom: theme.space.md,
      paddingVertical: theme.space.sm,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.card,
    },
    text: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
  });
