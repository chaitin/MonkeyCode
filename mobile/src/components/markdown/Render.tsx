/**
 * [INPUT]: 依赖 src/components/markdown/parse 的块与行内 token、src/ui/theme 的视觉 token。
 * [OUTPUT]: 把 Markdown token 渲染成 RN 视图：段落/标题/代码块(带高亮与复制)/列表/表格/行内代码。
 * [POS]: 助手消息正文的唯一排版实现；不支持 React Native 里的富文本库，全部自绘。
 * [PROTOCOL]: 支持的语法见 parse.ts；未知语法在解析阶段已降级为纯文本。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clipboard, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../../ui/HapticPressable';

import { monoFont, type Theme } from '../../ui/theme';
import { useStyles, useTheme } from '../../ui/ThemeProvider';
import { codeTextChildren, syntaxColors, useCodeLines } from '../SyntaxText';
import type { BlockToken, InlineToken } from './parse';
import { parseMarkdown } from './parse';

/* ---------------- 行内 ---------------- */

/** 行内 token 递归渲染；代码不再嵌套解析。 */
export function renderInline(
  tokens: InlineToken[],
  styles: ReturnType<typeof makeStyles>,
  keyPrefix = 'i',
): React.ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    if (token.type === 'text') return token.text;
    if (token.type === 'strong') {
      return (
        <Text key={key} style={styles.strong}>
          {renderInline(token.children, styles, key)}
        </Text>
      );
    }
    return (
      <Text key={key} style={styles.inlineCode}>
        {token.text}
      </Text>
    );
  });
}

/* ---------------- 代码块 ---------------- */

export interface CodeBlockProps {
  lang: string;
  code: string;
}

/** 浅灰底、圆角 12、左上语言名、右上复制按钮。 */
export function CodeBlock({ lang, code }: CodeBlockProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 认不出的语言返回 null，下面按纯文本渲染——涂错颜色比不涂更误导
  const lines = useCodeLines(code, lang);
  const colors = useMemo(() => syntaxColors(theme), [theme]);

  // 组件卸载时清掉计时器，否则测试与热重载会留下悬挂句柄
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(() => {
    Clipboard.setString(code);
    setCopied(true);
    // 1.5 秒后回到「复制」，避免一直显示成功误导用户
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }, [code]);

  return (
    <View style={styles.codeBox} testID="markdown-code-block">
      <View style={styles.codeHeader}>
        <Text style={styles.codeLang}>{lang || 'text'}</Text>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel="复制代码"
          testID="markdown-code-copy"
          onPress={copy}
          hitSlop={8}>
          <Text style={styles.codeCopy}>{copied ? '已复制' : '复制'}</Text>
        </HapticPressable>
      </View>
      <View style={styles.codeInner}>
        <Text style={styles.codeText} selectable>
          {lines ? codeTextChildren(lines, colors) : code}
        </Text>
      </View>
    </View>
  );
}

/* ---------------- 表格 ---------------- */

function TableBlock({
  header,
  rows,
}: {
  header: InlineToken[][];
  rows: InlineToken[][][];
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.table} testID="markdown-table">
      <View style={[styles.tableRow, styles.tableHeaderRow]}>
        {header.map((cell, index) => (
          <View
            key={`h-${index}`}
            style={[styles.tableCell, index === 0 && styles.tableCellFirst]}>
            <Text style={styles.tableHeaderText}>{renderInline(cell, styles, `h${index}`)}</Text>
          </View>
        ))}
      </View>
      {rows.map((row, rowIndex) => (
        <View key={`r-${rowIndex}`} style={styles.tableRow}>
          {row.map((cell, cellIndex) => (
            <View
              key={`c-${rowIndex}-${cellIndex}`}
              style={[styles.tableCell, cellIndex === 0 && styles.tableCellFirst]}>
              <Text style={styles.tableText}>{renderInline(cell, styles, `r${rowIndex}c${cellIndex}`)}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/* ---------------- 列表 ---------------- */

function ListBlock({
  ordered,
  start,
  items,
}: {
  ordered: boolean;
  start: number;
  items: InlineToken[][];
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.list}>
      {items.map((item, index) => (
        <View key={`li-${index}`} style={styles.listItem}>
          <Text style={styles.listMarker}>
            {ordered ? `${start + index}.` : '•'}
          </Text>
          <Text style={[styles.body, styles.listText]}>
            {renderInline(item, styles, `li${index}`)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/* ---------------- 块 ---------------- */

/** 单个块；标题按级别放大，其余保持正文。 */
export function renderBlock(
  block: BlockToken,
  index: number,
  styles: ReturnType<typeof makeStyles>,
  theme: Theme,
): React.JSX.Element {
  switch (block.type) {
    case 'heading': {
      return (
        <Text
          key={`b-${index}`}
          style={[styles.heading, headingStyle(block.level, theme)]}>
          {renderInline(block.spans, styles, `b${index}`)}
        </Text>
      );
    }
    case 'code':
      return (
        <CodeBlock key={`b-${index}`} lang={block.lang} code={block.code} />
      );
    case 'list':
      return (
        <ListBlock
          key={`b-${index}`}
          ordered={block.ordered}
          start={block.start}
          items={block.items}
        />
      );
    case 'table':
      return <TableBlock key={`b-${index}`} header={block.header} rows={block.rows} />;
    case 'quote':
      // 引用用左侧竖线 + 次级文字色，不铺底色：底色会和代码块撞在一起
      return (
        <View key={`b-${index}`} style={styles.quote}>
          <Text style={styles.quoteText} selectable>
            {renderInline(block.spans, styles, `b${index}`)}
          </Text>
        </View>
      );
    case 'paragraph':
    default:
      return (
        <Text key={`b-${index}`} style={styles.body} selectable>
          {renderInline(block.spans, styles, `b${index}`)}
        </Text>
      );
  }
}

/** 标题级别 → 字号；按主题刻度派生，跟着显示比例一起缩放。 */
function headingStyle(
  level: number,
  theme: Theme,
): { fontSize: number; lineHeight: number } {
  // h4 及以下与正文同号只加粗
  if (level >= 4) return { fontSize: theme.font.body, lineHeight: theme.lineHeight.body };
  // 100% 档正好是 22 / 19 / 17，与原设计一致
  const fontSize =
    level <= 1 ? theme.font.title + 2 : level === 2 ? theme.font.title - 1 : theme.font.title - 3;
  return { fontSize, lineHeight: Math.round(fontSize * (theme.lineHeight.body / theme.font.body)) };
}

export interface MarkdownProps {
  text: string;
  /** 已经解析好的块；测试可直接喂 token 跳过解析 */
  blocks?: BlockToken[];
}

/** Markdown 渲染入口。空文本不占位，返回 null 由调用方决定间距。 */
export function Markdown({ text, blocks }: MarkdownProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const resolved = blocks ?? parseMarkdown(text);
  if (resolved.length === 0) return null;
  return (
    <View style={styles.root}>
      {resolved.map((block, index) => renderBlock(block, index, styles, theme))}
    </View>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  root: { alignSelf: 'stretch' },
  body: {
    fontSize: theme.font.body,
    lineHeight: theme.lineHeight.body,
    color: theme.color.text,
  },
  strong: { fontWeight: theme.weight.semibold },
  heading: {
    fontWeight: theme.weight.semibold,
    color: theme.color.text,
    marginTop: theme.space.sm,
    marginBottom: theme.space.xs,
  },
  quote: {
    marginVertical: theme.space.sm,
    paddingLeft: theme.space.gap,
    borderLeftWidth: 3,
    borderLeftColor: theme.color.borderStrong,
  },
  quoteText: {
    fontSize: theme.font.body,
    lineHeight: theme.lineHeight.body,
    color: theme.color.textSecondary,
  },
  inlineCode: {
    fontFamily: monoFont,
    fontSize: theme.font.body - 2,
    backgroundColor: theme.color.inlineCodeBg,
    color: theme.color.text,
  },
  codeBox: {
    marginVertical: theme.space.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.codeBg,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space.md - theme.space.xs,
    paddingTop: theme.space.sm,
    paddingBottom: theme.space.xs,
  },
  codeLang: {
    fontSize: theme.font.caption,
    color: theme.color.textMuted,
  },
  codeCopy: {
    fontSize: theme.font.caption,
    color: theme.color.textSecondary,
  },
  codeInner: {
    marginHorizontal: theme.space.sm,
    marginBottom: theme.space.sm,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.bg,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.sm,
  },
  codeText: {
    fontFamily: monoFont,
    fontSize: theme.font.code,
    lineHeight: theme.lineHeight.code,
    color: theme.color.text,
  },
  table: {
    marginVertical: theme.space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.color.border,
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.border,
  },
  tableHeaderRow: { backgroundColor: theme.color.bg },
  // 单元格参与 flex 均分：minWidth 归零才能让长内容自己换行而不是把整行撑宽
  tableCell: { flex: 1, minWidth: 0, paddingVertical: theme.space.sm, paddingRight: theme.space.sm },
  // 左列窄、右列宽：与 plan 13.3 的表格示意图一致
  tableCellFirst: { flex: 0.8 },
  tableHeaderText: {
    fontSize: theme.font.caption + 1,
    fontWeight: '600',
    color: theme.color.text,
  },
  tableText: {
    fontSize: theme.font.caption + 1,
    lineHeight: theme.font.caption + 8,
    color: theme.color.text,
  },
  list: { marginVertical: theme.space.xs },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 2,
  },
  /*
    列表正文必须自己收缩。

    row 里默认 flexShrink 是 0，Text 会按「最长一行」的固有宽度排版，
    于是整段文字顶出气泡右边界（真机：列表项比段落宽出一截，被裁掉或压到边界外）。
    段落没有这个问题，因为它在纵向容器里，宽度自然被拉满。
  */
  listText: { flex: 1 },
  listMarker: {
    width: Math.round(20 * theme.scale),
    fontSize: theme.font.body,
    lineHeight: theme.lineHeight.body,
    color: theme.color.text,
  },
});

export default Markdown;
