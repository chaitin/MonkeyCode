/**
 * [INPUT]: 读取工作区文件结果，使用共享预览排版、语法高亮、Markdown 渲染和远程图片组件。
 * [OUTPUT]: 提供 CodeView、预览副标题及状态文案；文本可调字号与换行，Markdown 可在预览与源码间切换，图片可缩放。
 * [POS]: 工作区文件预览面板的内容区，页面负责取数，HTML 按源码显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React, { useMemo, useState } from 'react';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';

import type { WorkspaceRead } from '../api/workspace';
import { baseName } from '../api/workspace';
import { languageOfPath, type CodeLine } from '../lib/highlight';
import { type Theme } from '../ui/theme';
import { workspacePreviewTypography } from '../ui/typography';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { syntaxColors, tokenSpans, useCodeLines } from './SyntaxText';
import { PreviewImageZoom } from './PreviewImageZoom';
import { Markdown } from './markdown/Render';
import { SheetHeader } from './SheetContent';
import { t } from '../i18n';
import {
  formatBytes,
  isImagePath,
  isMarkdownPath,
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
  // 老执行端把 .md 报成 text，副标题按扩展名纠正，避免出现「文本 · arch.md」
  const kind =
    file && file.kind === 'text' && isMarkdownPath(file.path) ? 'markdown' : file?.kind;
  const type = file && kind && kind !== 'unavailable' ? KIND_TEXT[kind] : t('comp.file');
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

      <View style={[styles.frame, file?.kind === 'link' && isImagePath(file.path) && styles.imageFrame]}>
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
            <PreviewImageZoom key={file.path}
              testID="workspace-code-image"
              name={baseName(file.path)}
              url={file.linkUrl}
              authorization={file.linkHeaders?.Authorization}
              cacheKey={file.linkCacheKey}
              resizeMode="contain"
              accessibilityLabel={t('vx.previewOf', {
                name: baseName(file.path),
              })}
            />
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
        <TextViewer key={file.path} file={file} />
      )}
      </View>
    </View>
  );
}

/** 文本类文件的两种查看形态；非 Markdown 只有源码。 */
type ViewMode = 'preview' | 'source';

/**
 * 文本类文件的查看区。
 *
 * Markdown 默认给渲染后的文档，「源码」是同一份正文的逐行形态——两者共用
 * 一次 read 的结果，切换不重新取数。其他文本只有源码，不画切换控件。
 * 是否按文档渲染看服务端 kind 与扩展名的并集：老执行端会把 .md 报成 text。
 *
 * 字号与换行只作用于源码：预览按对话正文的排版角色渲染，是阅读形态，
 * 不跟着代码字号走；工具栏因此只在源码下出现这三个按钮。
 */
function TextViewer({ file }: { file: WorkspaceRead }): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  /* 服务端 kind 与扩展名取并集：老执行端会把 .md 报成 text，只信 kind 就退化成源码。 */
  const markdown = file.kind === 'markdown' || isMarkdownPath(file.path);
  /*
    用户没点过切换时按类型给默认形态：Markdown 先给文档，其余给源码。
    存 null 而不是初始值，是为了同一路径重试后类型变了（先 text 后 markdown）
    也能回到该类型的默认形态，而不是沿用上一次的「源码」。
  */
  const [picked, setPicked] = useState<ViewMode | null>(null);
  const mode: ViewMode = markdown ? picked ?? 'preview' : 'source';
  const [selectedSize, setSize] = useState<number>();
  const [wrap, setWrap] = useState(false);
  const content = file.content ?? '';
  const { code } = workspacePreviewTypography(theme.typography, selectedSize);
  const size = code.fontSize;
  const resize = (value: number) => setSize(Math.max(10, Math.min(32, Math.round(value))));
  const pinch = Gesture.Pinch().runOnJS(true).onEnd((event, success) => {
    if (success) resize(size * event.scale);
  });

  if (content.length === 0) {
    return (
      <View testID="workspace-code-blank" style={styles.state}>
        <Text style={styles.muted}>{t('comp.emptyFile')}</Text>
      </View>
    );
  }

  const modes: Array<{ value: ViewMode; label: string; icon: 'eye' | 'code' }> = [
    { value: 'preview', label: t('comp.preview'), icon: 'eye' },
    { value: 'source', label: t('comp.source'), icon: 'code' },
  ];
  return (
    <GestureHandlerRootView style={styles.codeScroll}>
      <View style={styles.toolbar}>
        {markdown ? (
          <View accessibilityRole="tablist" style={styles.modeSwitch}>
            {modes.map(item => {
              const active = mode === item.value;
              return (
                <HapticPressable
                  key={item.value}
                  accessibilityRole="tab"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: active }}
                  testID={`workspace-view-${item.value}`}
                  onPress={() => setPicked(item.value)}
                  hitSlop={4}
                  style={[styles.modeButton, active && styles.modeButtonActive]}
                >
                  <Icon
                    name={item.icon}
                    size={15}
                    color={active ? theme.color.primary : theme.color.textMuted}
                  />
                  <Text style={[styles.modeText, active && styles.modeTextActive]}>
                    {item.label}
                  </Text>
                </HapticPressable>
              );
            })}
          </View>
        ) : (
          <View />
        )}
        {mode === 'source' ? (
          <View style={styles.fontTools}>
            {[-1, 1].map(step => (
              <HapticPressable key={step} accessibilityRole="button" hitSlop={4}
                disabled={step < 0 ? size <= 10 : size >= 32}
                onPress={() => resize(size + step * 2)} style={styles.fontButton}>
                <Text style={styles.retry}>{step < 0 ? 'A−' : 'A+'}</Text>
              </HapticPressable>
            ))}
            <HapticPressable accessibilityRole="togglebutton" accessibilityLabel={t('comp.wrapLines')} hitSlop={4}
              accessibilityState={{ checked: wrap }} onPress={() => setWrap(value => !value)}
              style={styles.fontButton}>
              <View style={[styles.wrapGlyph, wrap && styles.activeTool]}>
                <Icon name="text-wrap" size={18} color={wrap ? theme.color.primary : theme.color.textMuted} />
              </View>
            </HapticPressable>
          </View>
        ) : null}
      </View>
      {mode === 'preview' ? (
        /* 文档面用页面底色：代码块的底色就是 codeBg，直接铺在代码面板上会糊成一片 */
        <View style={styles.markdownSurface}>
          <ScrollView
            testID="workspace-markdown-preview"
            style={styles.codeScroll}
            contentContainerStyle={styles.markdownContent}
          >
            <Markdown text={content} />
          </ScrollView>
        </View>
      ) : (
        <GestureDetector gesture={pinch}>
          <View collapsable={false} style={styles.codeScroll}>
            <SourceLines content={content} path={file.path} size={size} wrap={wrap} />
          </View>
        </GestureDetector>
      )}
    </GestureHandlerRootView>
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
function SourceLines({
  content,
  path,
  size,
  wrap,
}: {
  content: string;
  path: string;
  /** 当前代码字号（pt），由工具栏与捏合手势改 */
  size: number;
  wrap: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const lines = splitCodeLines(content);
  const highlighted = useCodeLines(content, languageOfPath(path));
  const colors = useMemo(() => syntaxColors(theme), [theme]);
  const { code, gutter } = workspacePreviewTypography(theme.typography, size);

  const rows = lines.map((line, index) => (
    <View key={index} style={styles.line}>
      <Text style={[styles.lineNo, gutter]}>
        {String(index + 1).padStart(String(lines.length).length, ' ')}
      </Text>
      <Text style={[styles.codeText, code, wrap && styles.wrappedText]}>
        {rowChildren(line, highlighted?.[index], colors, index)}
      </Text>
    </View>
  ));
  return (
    <ScrollView testID="workspace-code-lines" style={styles.codeScroll}>
      {wrap ? <View style={styles.codeContent}>{rows}</View> : <ScrollView
        horizontal
        contentContainerStyle={styles.codeContent}
        accessibilityLabel={t('c7.sourceOf', { name: baseName(path) })}
      >
        <View>{rows}</View>
      </ScrollView>}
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
    imageFrame: { backgroundColor: '#000000' },
    wrappedText: { flex: 1, minWidth: 0 },
    activeTool: { backgroundColor: theme.color.bgPressed, borderRadius: theme.radius.md },
    /* 工具条单行：左侧视图切换，右侧字号与换行；高度固定，切换视图时不跳动。 */
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 37,
      marginBottom: theme.space.xs,
    },
    fontTools: { flexDirection: 'row', alignItems: 'center' },
    /*
      切换器不画轨道底：预览面板的底色是 codeBg（纯黑／纯白），
      轨道色在深浅两套里会有一端几乎看不见。只给选中项一块淡底，
      两种底色上都能读出来，也不必再为选中态另找一档色。
    */
    modeSwitch: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xxs,
    },
    modeButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      minHeight: 30,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
    },
    modeButtonActive: { backgroundColor: theme.color.bgPressed },
    modeText: { ...theme.typography.section, color: theme.color.textMuted },
    modeTextActive: { color: theme.color.primary },
    /*
      文档面用页面底色而不是代码底色：代码块本身就铺 codeBg，
      两者同色时阅读时的「块」感会消失。描一道极细的边把面框住，
      浅色主题下 #fdfdfc 与纯白面板也只差一点点，靠这道线分层。
    */
    markdownSurface: {
      flex: 1,
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bg,
      overflow: 'hidden',
    },
    /* 预览按对话正文的左右留白排，与聊天里的 Markdown 同一口径。 */
    markdownContent: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.gap,
    },
    wrapGlyph: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
    fontButton: { minWidth: 44, minHeight: 37, alignItems: 'center', justifyContent: 'center' },
    codeScroll: { flex: 1 },
    codeContent: { paddingVertical: theme.space.sm },
    line: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    lineNo: {
      textAlign: 'right',
      paddingRight: 6,
      color: theme.color.textFaint,
    },
    codeText: {
      paddingRight: theme.space.gap,
      color: theme.color.textSecondary,
    },
  });

export default CodeView;
