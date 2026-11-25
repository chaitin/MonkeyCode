/**
 * [INPUT]: 依赖 api/workspace 的 parseDiffHunks 与主题 token。
 * [OUTPUT]: 原始 unified diff 的渲染：hunk 头灰条、双行号列、+ 绿 / − 红 / 上下文无色。
 * [POS]: 变更段每个文件块展开后的正文；不自己发请求，也不自己算统计以外的东西。
 * [PROTOCOL]: 行号、hunk 都从 diff 文本解析（服务端只给原文）；
 *             truncated / untracked 是服务端字段，必须显式提示，不能当成空 diff。
 */

import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { DiffHunk, DiffLine } from '../api/workspace';
import { parseDiffHunks } from '../api/workspace';
import { type Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';
import { t } from '../i18n';
import { previewFontSize } from '../lib/workspace-preview';

/** 服务端截断时的提示文案，页面与测试共用。 */
export const DIFF_TRUNCATED_TEXT = t('c2.diffTruncated');

/** 未跟踪的新文件没有任何版本可对比。 */
export const DIFF_UNTRACKED_TEXT = t('c2.untrackedFile');

export interface DiffViewProps {
  source?: { content: string } | { notice: string };
  /** 原始 unified diff 文本 */
  diff: string;
  /** 服务端已截断 */
  truncated?: boolean;
  /** 新文件未跟踪 */
  untracked?: boolean;
  /** 文件名，用于无障碍 */
  path?: string;
}

/** diff 正文；空 hunk 与二进制文件给独立提示，不渲染空白块。 */
export function DiffView({
  diff,
  truncated = false,
  untracked = false,
  path,
  source,
}: DiffViewProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const hunks = parseDiffHunks(diff);

  return (
    <View testID="diff-view" style={styles.root}>
      {truncated ? (
        <Text testID="diff-truncated" style={styles.notice}>
          {DIFF_TRUNCATED_TEXT}
        </Text>
      ) : null}
      {untracked ? (
        <Text testID="diff-untracked" style={styles.notice}>
          {DIFF_UNTRACKED_TEXT}
        </Text>
      ) : null}

      {source && 'content' in source ? (
        <ScrollView horizontal style={styles.scroll} contentContainerStyle={styles.sourceContent}>
          <Text selectable testID="diff-source" style={styles.code}>{source.content}</Text>
        </ScrollView>
      ) : hunks.length === 0 ? (
        <Text testID="diff-empty" style={styles.empty}>
          {source && 'notice' in source ? source.notice : t('vx.noTextDiff')}
        </Text>
      ) : (
        <ScrollView
          horizontal
          style={styles.scroll}
          contentContainerStyle={styles.content}
          accessibilityLabel={path ? t('c7.diffOf', { path }) : t('c2.fileDiff')}
        >
          <View>
            {hunks.map((hunk, hunkIndex) => (
              <HunkBlock key={`hunk-${hunkIndex}`} hunk={hunk} />
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

function HunkBlock({ hunk }: { hunk: DiffHunk }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View>
      <View style={styles.hunkHeader}>
        <Text numberOfLines={1} style={styles.hunkText}>
          {hunk.header}
        </Text>
      </View>
      {hunk.lines.map((line, index) => (
        <DiffRow key={`line-${index}`} line={line} />
      ))}
    </View>
  );
}

function DiffRow({ line }: { line: DiffLine }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const sign = line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' ';

  return (
    <View
      style={[
        styles.line,
        line.type === 'add' && styles.lineAdd,
        line.type === 'del' && styles.lineDel,
      ]}
    >
      <Text style={styles.oldNo}>{line.oldLine ?? ''}</Text>
      <Text style={styles.newNo}>{line.newLine ?? ''}</Text>
      <Text
        style={[
          styles.sign,
          line.type === 'add' && styles.signAdd,
          line.type === 'del' && styles.signDel,
        ]}
      >
        {sign}
      </Text>
      <Text
        style={[
          styles.code,
          line.type === 'add' && styles.codeAdd,
          line.type === 'del' && styles.codeDel,
        ]}
      >
        {line.text.length > 0 ? line.text : ' '}
      </Text>
    </View>
  );
}

const makeStyles = (theme: Theme) => {
  const base = theme.typography.code;
  const fontSize = previewFontSize(base.fontSize);
  const lineHeight = Math.round(base.lineHeight * fontSize / base.fontSize);
  const gutter = { ...theme.typography.codeGutter, fontSize: Math.round(theme.typography.codeGutter.fontSize * fontSize / base.fontSize), lineHeight };
  return StyleSheet.create({
    root: { backgroundColor: theme.color.codeBg },
    scroll: { maxWidth: '100%' },
    content: { paddingBottom: theme.space.xs },
    sourceContent: { padding: theme.space.sm },
    hunkHeader: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.xs + 1,
      backgroundColor: theme.color.infoBg,
      borderTopWidth: 0,
      borderBottomWidth: 0,
      borderColor: theme.color.border,
    },
    hunkText: {
      ...theme.typography.codeCaption,
      fontSize, lineHeight,
      color: theme.color.textSecondary,
    },
    line: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      minHeight: lineHeight,
    },
    lineAdd: { backgroundColor: theme.color.successBg },
    lineDel: { backgroundColor: theme.color.dangerBg },
    oldNo: {
      width: 30,
      textAlign: 'right',
      paddingRight: theme.space.xs + 2,
      ...gutter,
      color: theme.color.textFaint,
    },
    newNo: {
      width: 30,
      textAlign: 'right',
      paddingRight: theme.space.xs + 2,
      ...gutter,
      color: theme.color.textFaint,
    },
    sign: {
      width: 14,
      textAlign: 'center',
      ...gutter,
      color: theme.color.textFaint,
    },
    signAdd: { color: theme.color.success },
    signDel: { color: theme.color.danger },
    code: {
      paddingRight: theme.space.gap,
      ...theme.typography.code,
      fontSize, lineHeight,
      color: theme.color.textSecondary,
    },
    codeAdd: { color: theme.color.success },
    codeDel: { color: theme.color.danger },
    notice: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.warning,
      backgroundColor: theme.color.warningBg,
    },
    empty: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
};

export default DiffView;
