/**
 * [INPUT]: 依赖 api/workspace 的读取结果、Image、主题 token。
 * [OUTPUT]: 代码预览：等宽逐行 + 行号列 + 按扩展名着色；图片走 Image；不可预览按原因出中文。
 * [POS]: 工作区「文件」段的下半部分；文件内容由页面拉取后传进来。
 * [PROTOCOL]: kind 只有 text / markdown / html 走源码渲染——本阶段不执行 HTML；
 *             image 用服务端给的 imageUrl；unavailable 只看 reason。
 */

import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { WorkspaceRead } from '../api/workspace';
import { baseName } from '../api/workspace';
import { languageOfPath, type CodeLine } from '../lib/highlight';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { syntaxColors, tokenSpans, useCodeLines } from './SyntaxText';
import { t } from '../i18n';

/** 预览头里的类型标签。 */
const KIND_TEXT: Record<WorkspaceRead['kind'], string> = {
  text: t('comp.text'),
  markdown: 'Markdown',
  html: 'HTML',
  image: t('comp.image'),
  unavailable: t('comp.notPreviewable'),
};

/** 不可预览原因 → 中文；未知原因原样显示，至少不是空白。 */
export const UNAVAILABLE_TEXT: Record<string, string> = {
  missing: t('comp.fileGone'),
  too_large: t('comp.fileTooLarge'),
  binary: t('comp.binaryNoPreview'),
  not_file: t('comp.notAFile'),
};

export function unavailableText(reason?: string): string {
  if (!reason) return t('comp.fileUnsupported');
  return UNAVAILABLE_TEXT[reason] ?? t('c7.previewUnsupported', { reason });
}

/** 按行切开；统一 CRLF，空内容返回空数组。 */
export function splitCodeLines(content: string): string[] {
  if (content.length === 0) return [];
  return content.replace(/\r\n/g, '\n').split('\n');
}

export interface CodeViewProps {
  /** 已读取的文件；null 表示还没选 / 还没读回来 */
  file: WorkspaceRead | null;
  loading?: boolean;
  error?: string | null;
  /** 正在读取的路径：加载态也能先把文件名画出来 */
  pendingPath?: string | null;
  onRetry?(): void;
}

/** 代码 / 图片 / 不可预览的统一预览块；占满父容器剩余高度。 */
export function CodeView({
  file,
  loading = false,
  error = null,
  pendingPath = null,
  onRetry,
}: CodeViewProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const path = file?.path ?? pendingPath ?? '';

  return (
    <View testID="workspace-code" style={styles.root}>
      <View style={styles.head}>
        <Text numberOfLines={1} style={styles.fileName}>
          {path ? baseName(path) : t('c3.preview')}
        </Text>
        {file ? <Text style={styles.kind}>{KIND_TEXT[file.kind]}</Text> : null}
      </View>

      {error ? (
        <View testID="workspace-code-error" style={styles.state}>
          <Text style={styles.errorText}>{error}</Text>
          {onRetry ? (
            <HapticPressable
              accessibilityRole="button"
              testID="workspace-code-retry"
              onPress={onRetry}
              hitSlop={8}
            >
              <Text style={styles.retry}>{t('c3.retry')}</Text>
            </HapticPressable>
          ) : null}
        </View>
      ) : loading ? (
        <View testID="workspace-code-loading" style={styles.state}>
          <ActivityIndicator color={theme.color.textMuted} size="small" />
          <Text style={styles.muted}>{t('comp.reading')}</Text>
        </View>
      ) : !file ? (
        <View testID="workspace-code-empty" style={styles.state}>
          <Text style={styles.muted}>{t('comp.pickAFile')}</Text>
        </View>
      ) : file.kind === 'unavailable' ? (
        <View testID="workspace-code-unavailable" style={styles.state}>
          <Text style={styles.muted}>{file.reason === 'binary' || file.reason === 'too_large' ? t('vx.unpreviewableFileHint') : unavailableText(file.reason)}</Text>
        </View>
      ) : file.kind === 'image' ? (
        file.imageUrl ? (
          <View style={styles.imageBox}>
            <Image
              testID="workspace-code-image"
              accessibilityLabel={t('vx.previewOf', {
          name: baseName(file.path),
        })}
              source={{ uri: file.imageUrl }}
              resizeMode="contain"
              style={styles.image}
            />
          </View>
        ) : (
          <View style={styles.state}>
            <Text style={styles.muted}>{t('comp.imageMissing')}</Text>
          </View>
        )
      ) : (
        <CodeLines content={file.content ?? ''} path={file.path} />
      )}
    </View>
  );
}

/**
 * 逐行渲染。
 *
 * 纵向滚动在外、横向滚动在内：代码不折行才看得出缩进，窄屏上靠左右滑动看长行。
 * 行号列固定宽度，跟着代码一起横移，不单独悬浮。
 *
 * 语言由扩展名推断（languageOfPath）；推断不出或 Prism 没有该语法时按纯文本，
 * 不做「猜一个语言涂色」——涂错颜色会让人误读变量作用域。
 */
function CodeLines({
  content,
  path,
}: {
  content: string;
  path: string;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const lines = splitCodeLines(content);
  const highlighted = useCodeLines(content, languageOfPath(path));
  const colors = useMemo(() => syntaxColors(theme), [theme]);

  if (lines.length === 0) {
    return (
      <View testID="workspace-code-blank" style={styles.state}>
        <Text style={styles.muted}>{t('comp.emptyFile')}</Text>
      </View>
    );
  }

  return (
    <ScrollView testID="workspace-code-lines" style={styles.codeScroll}>
      <ScrollView
        horizontal
        contentContainerStyle={styles.codeContent}
        accessibilityLabel={t('c7.sourceOf', { name: baseName(path) })}
      >
        <View>
          {lines.map((line, index) => (
            <View key={`line-${index}`} style={styles.line}>
              <Text style={styles.lineNo}>{index + 1}</Text>
              <Text style={styles.codeText}>
                {rowChildren(line, highlighted?.[index], colors, index)}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

/** 一行的内容：能高亮就用着色片段，否则原文；空行补空格占住行高。 */
function rowChildren(
  line: string,
  highlighted: CodeLine | undefined,
  colors: ReturnType<typeof syntaxColors>,
  index: number,
): React.ReactNode {
  if (highlighted && highlighted.tokens.length > 0) {
    return tokenSpans(highlighted.tokens, colors, `l${index}`);
  }
  return line.length > 0 ? line : ' ';
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.color.codeBg },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    fileName: {
      flex: 1,
      minWidth: 0,
      ...theme.typography.code,
      color: theme.color.textSecondary,
    },
    kind: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    state: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.lg,
    },
    muted: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    errorText: {
      ...theme.typography.description,
      color: theme.color.danger,
      textAlign: 'center',
    },
    retry: {
      ...theme.typography.label,
      color: theme.color.primary,
    },
    imageBox: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.space.sm,
    },
    image: {
      width: '100%',
      height: '100%',
      backgroundColor: theme.color.bg,
    },
    codeScroll: { flex: 1 },
    codeContent: { paddingVertical: theme.space.sm },
    line: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      minHeight: theme.typography.code.lineHeight,
    },
    lineNo: {
      width: 38,
      textAlign: 'right',
      paddingRight: theme.space.sm,
      ...theme.typography.codeGutter,
      color: theme.color.textFaint,
    },
    codeText: {
      paddingRight: theme.space.gap,
      ...theme.typography.code,
      color: theme.color.textSecondary,
    },
  });

export default CodeView;
