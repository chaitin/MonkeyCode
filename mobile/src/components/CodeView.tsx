/**
 * [INPUT]: 依赖 api/workspace 的读取结果、主题 token。
 * [OUTPUT]: 代码预览：等宽逐行 + 行号列 + 按扩展名着色；图片走 Image；不可预览按原因出中文。
 * [POS]: 工作区「文件」段的下半部分；文件内容由页面拉取后传进来。
 * [PROTOCOL]: kind 只有 text / markdown / html 走源码渲染——本阶段不执行 HTML；
 *             image 用服务端给的 imageUrl；unavailable 只看 reason。
 */

import React, { useMemo } from 'react';
import {
  ActivityIndicator,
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
import { RemoteImage } from './RemoteImage';
import { SheetHeader } from './SheetContent';
import { t } from '../i18n';
import {
  formatBytes,
  isImagePath,
} from '../lib/workspace-preview';

/** 预览头里的类型标签。 */
const KIND_TEXT: Record<WorkspaceRead['kind'], string> = {
  text: t('comp.text'),
  markdown: 'Markdown',
  html: 'HTML',
  image: t('comp.image'),
  link: t('comp.file'),
  unavailable: t('comp.notPreviewable'),
};

export function filePreviewSubtitle(file: WorkspaceRead | null, displayPath: string): string {
  const type = file && file.kind !== 'unavailable' ? KIND_TEXT[file.kind] : t('comp.file');
  return type + ' · ' + displayPath;
}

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
  subtitle: string;
  onClose(): void;
}

/** 代码 / 图片 / 不可预览的统一预览块；占满父容器剩余高度。 */
export function CodeView({
  file,
  loading = false,
  error = null,
  pendingPath = null,
  onRetry,
  subtitle,
  onClose,
}: CodeViewProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const path = file?.path ?? pendingPath ?? '';

  return (
    <View testID="workspace-code" style={styles.root}>
      <SheetHeader
        title={path ? baseName(path) : t('c3.preview')}
        description={subtitle}
        compactPath
        descriptionLines={1}
        testID="workspace-preview-header"
        closeTestID="workspace-preview-close"
        onClose={onClose}
      />

      <View style={styles.frame}>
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
      ) : file.kind === 'link' ? (
        /*
          正文没经过 ACP：只签了地址。这里只管「怎么展示」，取数通道已经由
          页面决定过了。previewable 是格式层面的结论，与大小无关 ——
          一份 800 KiB 的 markdown 同样走 link，但它仍可预览。
        */
        file.previewable && isImagePath(file.path) && file.linkUrl ? (
          /*
            远程图片先落本地再渲染：<Image> 的跨请求认证头在各端支持不一，
            失败时只表现成空白。RemoteImage 自己带加载与失败态。
          */
          <View style={styles.imageBox}>
            <RemoteImage
              testID="workspace-code-image"
              name={baseName(file.path)}
              url={file.linkUrl}
              authorization={file.linkHeaders?.Authorization}
              cacheKey={file.linkCacheKey}
              resizeMode="contain"
              style={styles.image}
              containerStyle={styles.imageBox}
              accessibilityLabel={t('vx.previewOf', {
                name: baseName(file.path),
              })}
            />
          </View>
        ) : (
          <View testID="workspace-code-link" style={styles.state}>
            <Text style={styles.muted}>
              {!file.previewable
                ? t('vx.unpreviewableFileHint')
                : t('vx.fileTooLargeToPreview', {
                    size: formatBytes(file.size ?? 0),
                  })}
            </Text>
          </View>
        )
      ) : file.kind === 'image' ? (
        /*
          老的 read 通道仍可能返回 kind=image（旧服务端、小图）。这里只做兜底：
          新路径下图片一律走 link，正文不经过 ACP。
        */
        <View style={styles.state}>
          <Text style={styles.muted}>{t('comp.imageMissing')}</Text>
        </View>
      ) : (
        <CodeLines content={file.content ?? ''} path={file.path} />
      )}
      </View>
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
    root: { flex: 1, backgroundColor: theme.color.bgSubtle },
    frame: {
      flex: 1,
      marginVertical: theme.space.gap,
      marginHorizontal: theme.space.gap + 2,
      padding: theme.space.sm,
      borderRadius: theme.radius.card,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.codeBg,
      overflow: 'hidden',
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
