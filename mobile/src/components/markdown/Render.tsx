/** Markdown-it AST rendered with native controls, semantic typography, Prism and MathJax SVG. */
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from 'react-native';
import { HapticPressable } from '../../ui/HapticPressable';
import { copyText } from '../../lib/clipboard';
import { useStyles, useTheme } from '../../ui/ThemeProvider';
import type { Theme } from '../../ui/theme';
import { Icon } from '../../ui/Icon';
import { DrawerPanBoundary } from '../ConversationDrawer';
import { codeTextChildren, syntaxColors, useCodeLines } from '../SyntaxText';
import { InlineContent, ParagraphContent } from './Inline';
import { MarkdownTable } from './MarkdownTable';
import { MathBlock } from './MathView';
import { createStreamingMarkdownParser, type BlockToken } from './parse';
import { t } from '../../i18n';
import { showToast } from '../../ui/toast';

export interface CodeBlockProps {
  lang: string;
  code: string;
}
export const CodeBlock = memo(function CodeBlockContent({
  lang,
  code,
}: CodeBlockProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lines = useCodeLines(code, lang);
  const colors = useMemo(() => syntaxColors(theme), [theme]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = useCallback(() => {
    try {
      copyText(code);
    } catch {
      showToast(t('common.copyUnsupported'));
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }, [code]);
  return (
    <View style={styles.codeBox} testID="markdown-code-block">
      <View style={styles.codeHeader}>
        <Text style={styles.codeLang}>{lang || 'text'}</Text>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={t('c7.copyCode')}
          testID="markdown-code-copy"
          onPress={copy}
          hitSlop={8}
          style={styles.copyHit}
        >
          <Text style={styles.codeCopy}>{copied ? t('c2.copied') : t('c2.copy')}</Text>
        </HapticPressable>
      </View>
      <DrawerPanBoundary>
        <ScrollView
          testID="markdown-code-scroll"
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator
          style={styles.horizontal}
        >
          <Text style={styles.codeText} selectable>
            {lines ? codeTextChildren(lines, colors) : code}
          </Text>
        </ScrollView>
      </DrawerPanBoundary>
    </View>
  );
});

function ListBlock({
  block,
  serverUrl,
  textColor,
}: {
  block: Extract<BlockToken, { type: 'list' }>;
  serverUrl?: string;
  textColor?: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.list}>
      {block.items.map((item, index) => (
        <View key={index} style={styles.listItem}>
          {item.checked !== undefined ? (
            <View
              accessibilityRole="checkbox"
              accessibilityLabel={item.checked ? t('c2.completedMark') : t('c2.incompleteMark')}
              accessibilityState={{ checked: item.checked, disabled: true }}
              style={[styles.check, item.checked && styles.checked]}
            >
              {item.checked ? (
                <Icon
                  name="check"
                  size={12}
                  color={theme.color.primaryForeground}
                />
              ) : null}
            </View>
          ) : (
            <Text
              style={[
                styles.listMarker,
                textColor ? { color: textColor } : null,
              ]}
            >
              {block.ordered ? `${block.start + index}.` : '•'}
            </Text>
          )}
          <View style={styles.listBody}>
            <Blocks
              blocks={item.blocks}
              serverUrl={serverUrl}
              textColor={textColor}
              compact
            />
          </View>
        </View>
      ))}
    </View>
  );
}
function headingStyle(level: number, theme: Theme): TextStyle {
  return level === 1
    ? theme.typography.messageTitle
    : level === 2
    ? theme.typography.messageSubheading
    : theme.typography.messageHeading;
}
function Blocks({
  blocks,
  serverUrl,
  textColor,
  compact = false,
}: {
  blocks: BlockToken[];
  serverUrl?: string;
  textColor?: string;
  compact?: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View style={[styles.blocks, compact && styles.compactBlocks]}>
      {blocks.map((block, index) => {
        const key = `block:${index}:${block.type}`;
        switch (block.type) {
          case 'heading':
            return (
              <Text
                key={key}
                selectable
                style={[styles.heading, headingStyle(block.level, theme)]}
              >
                <InlineContent
                  tokens={block.spans}
                  textStyle={{
                    ...headingStyle(block.level, theme),
                    color: textColor ?? theme.color.text,
                  }}
                  serverUrl={serverUrl}
                />
              </Text>
            );
          case 'code':
            return <CodeBlock key={key} code={block.code} lang={block.lang} />;
          case 'list':
            return (
              <ListBlock
                key={key}
                block={block}
                serverUrl={serverUrl}
                textColor={textColor}
              />
            );
          case 'quote':
            return (
              <View key={key} style={styles.quote}>
                <Blocks
                  blocks={block.blocks}
                  serverUrl={serverUrl}
                  textColor={textColor}
                  compact
                />
              </View>
            );
          case 'table':
            return (
              <MarkdownTable
                key={key}
                block={block}
                serverUrl={serverUrl}
                textColor={textColor}
              />
            );
          case 'math':
            return (
              <MathBlock key={key} tex={block.tex} display={block.display} />
            );
          case 'spacer':
            return <View key={key} style={styles.spacer} />;
          case 'paragraph':
            return (
              <ParagraphContent
                key={key}
                tokens={block.spans}
                textStyle={
                  textColor ? { ...styles.body, color: textColor } : styles.body
                }
                serverUrl={serverUrl}
              />
            );
        }
      })}
    </View>
  );
}
export interface MarkdownProps {
  text: string;
  streaming?: boolean;
  blocks?: BlockToken[];
  serverUrl?: string;
  /** 覆盖正文颜色；用户气泡的主色底需要固定白字。 */
  textColor?: string;
}
export const Markdown = memo(function MarkdownContent({
  text,
  streaming = false,
  blocks,
  serverUrl,
  textColor,
}: MarkdownProps) {
  const parse = useMemo(() => createStreamingMarkdownParser(), []);
  const resolved = useMemo(
    () => blocks ?? parse(text, streaming),
    [blocks, parse, streaming, text],
  );
  if (!resolved.length) return null;
  return (
    <Blocks blocks={resolved} serverUrl={serverUrl} textColor={textColor} />
  );
});
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    blocks: { alignSelf: 'stretch', minWidth: 0, gap: theme.space.md },
    compactBlocks: { gap: theme.space.gap },
    body: { ...theme.typography.messageBody, color: theme.color.text },
    heading: { color: theme.color.text, marginTop: theme.space.sm },
    quote: {
      backgroundColor: theme.color.markdownQuoteBg,
      borderLeftWidth: 3,
      borderLeftColor: theme.color.primary,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      borderRadius: theme.radius.sm,
    },
    spacer: { height: theme.space.xs },
    codeBox: {
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.codeBg,
      overflow: 'hidden',
    },
    codeHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingLeft: theme.space.gap,
      paddingRight: theme.space.sm,
      minHeight: 36,
    },
    codeLang: { ...theme.typography.caption, color: theme.color.textMuted },
    codeCopy: {
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    copyHit: {
      minHeight: 36,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    horizontal: { flexGrow: 0, flexShrink: 0, maxWidth: '100%' },
    codeText: {
      ...theme.typography.code,
      color: theme.color.text,
      paddingHorizontal: theme.space.gap,
      paddingBottom: theme.space.gap,
    },
    list: { gap: theme.space.xs },
    listItem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.xs,
    },
    listBody: { flex: 1, minWidth: 0 },
    listMarker: {
      minWidth: 20 * theme.scale,
      ...theme.typography.messageBody,
      color: theme.color.primary,
      textAlign: 'right',
    },
    check: {
      width: 16,
      height: 16,
      marginTop: Math.max(
        2,
        (theme.typography.messageBody.lineHeight - 16) / 2,
      ),
      borderRadius: 4,
      borderWidth: 1,
      borderColor: theme.color.borderStrong,
      justifyContent: 'center',
      alignItems: 'center',
      flexShrink: 0,
    },
    checked: {
      backgroundColor: theme.color.primary,
      borderColor: theme.color.primary,
    },
  });
export default Markdown;
