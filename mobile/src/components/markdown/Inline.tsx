/** Inline formatting stays native; paragraph images and math are lifted out of text attachments. */
import React from 'react';
import { Linking, Text, View, StyleSheet, type TextStyle } from 'react-native';
import { useTheme } from '../../ui/ThemeProvider';
import { showToast } from '../../ui/toast';
import type { InlineToken } from './parse';
import { markdownUrl } from './links';
import { InlineCode } from './InlineCode';
import { MarkdownImage } from './MarkdownImage';
import { MathBlock } from './MathView';
import { t } from '../../i18n';

type ImageToken = Extract<InlineToken, { type: 'image' }>;
type MathToken = Extract<InlineToken, { type: 'math' }>;
type Segment = { spans: InlineToken[] } | { image: ImageToken } | { math: MathToken };
export function splitParagraphImages(tokens: InlineToken[]): Segment[] {
  const result: Segment[] = [];
  const append = (segment: Segment) => {
    const previous = result[result.length - 1];
    if ('spans' in segment && previous && 'spans' in previous)
      previous.spans.push(...segment.spans);
    else result.push(segment);
  };
  for (const token of tokens) {
    if (token.type === 'image') append({ image: token });
    else if (token.type === 'math') append({ math: token });
    else if ('children' in token) {
      for (const segment of splitParagraphImages(token.children)) {
        append(
          'image' in segment
            ? segment
            : 'math' in segment
            ? segment
            : { spans: [{ ...token, children: segment.spans }] },
        );
      }
    } else append({ spans: [token] });
  }
  return result;
}
export function InlineContent({
  tokens,
  textStyle,
  serverUrl,
}: {
  tokens: InlineToken[];
  textStyle: TextStyle;
  serverUrl?: string;
}) {
  const theme = useTheme();
  return (
    <>
      {tokens.map((token, index) => {
        if (token.type === 'text') return token.text;
        if (token.type === 'image') return token.alt;
        /*
          标题、表格单元格这些只能放 Text 的地方，公式退回源码显示。
          段落走 ParagraphContent，那里的公式是真正的 SVG。
        */
        if (token.type === 'math') return `$${token.tex}$`;
        if (token.type === 'code')
          return (
            <InlineCode
              key={index}
              content={token.text}
              textStyle={textStyle}
            />
          );
        const style =
          token.type === 'strong'
            ? theme.typography.messageEmphasis
            : token.type === 'em'
            ? theme.typography.italic
            : token.type === 'strike'
            ? theme.typography.strike
            : undefined;
        const url =
          token.type === 'link' ? markdownUrl(token.href, serverUrl) : null;
        const color = url ? { color: theme.color.link } : undefined;
        return (
          <Text
            key={index}
            style={[style, color]}
            accessibilityRole={url ? 'link' : undefined}
            onPress={
              url
                ? () => {
                    Linking.openURL(url).catch(() =>
                      showToast(t('c7.linkUnavailable')),
                    );
                  }
                : undefined
            }
          >
            <InlineContent
              tokens={token.children}
              serverUrl={serverUrl}
              textStyle={{ ...textStyle, ...style, ...color }}
            />
          </Text>
        );
      })}
    </>
  );
}
export function ParagraphContent({
  tokens,
  textStyle,
  serverUrl,
}: {
  tokens: InlineToken[];
  textStyle: TextStyle;
  serverUrl?: string;
}) {
  const segments = splitParagraphImages(tokens);
  /*
    含公式的段落换成可换行的行布局。

    react-native-svg 画出来的是原生视图，塞不进 <Text>，公式只能和文字做
    兄弟节点。行布局让短前缀（"设 "）和公式待在同一行，长文本才会各自换行；
    纯文本段落保持原来的列布局，不受影响。
  */
  const flow = segments.some(segment => 'math' in segment);
  return (
    <View style={flow ? styles.mathParagraph : styles.paragraph}>
      {segments.map((segment, index) => {
        if ('math' in segment) {
          return (
            <MathBlock
              key={`math:${index}`}
              tex={segment.math.tex}
              display={false}
            />
          );
        }
        if ('image' in segment) {
          return (
            <View key={`image:${index}`} style={flow && styles.blockItem}>
              <MarkdownImage {...segment.image} serverUrl={serverUrl} />
            </View>
          );
        }
        return (
          <Text key={`text:${index}`} selectable style={textStyle}>
            <InlineContent
              tokens={segment.spans}
              textStyle={textStyle}
              serverUrl={serverUrl}
            />
          </Text>
        );
      })}
    </View>
  );
}
const styles = StyleSheet.create({
  paragraph: { minWidth: 0, alignSelf: 'stretch', gap: 4 },
  // 行布局只在含公式时用：短文本能和公式同排，长文本各自换行
  mathParagraph: {
    minWidth: 0,
    alignSelf: 'stretch',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 2,
    rowGap: 4,
  },
  // 图片在行布局里独占一行，宽度不跟着公式挤
  blockItem: { flexBasis: '100%' },
});
