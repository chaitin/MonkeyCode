/** Inline formatting stays native; paragraph images are lifted out of text attachments. */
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
type Segment = { spans: InlineToken[] } | { image: ImageToken };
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
    else if ('children' in token) {
      for (const segment of splitParagraphImages(token.children)) {
        append(
          'image' in segment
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
        if (token.type === 'math') return (
          <MathBlock key={index} tex={token.tex} display={false} fontSize={textStyle.fontSize} ink={textStyle.color} />
        );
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
  return (
    <View style={styles.paragraph}>
      {segments.map((segment, index) => {
        if ('image' in segment) {
          return (
            <MarkdownImage key={`image:${index}`} {...segment.image} serverUrl={serverUrl} />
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
});
