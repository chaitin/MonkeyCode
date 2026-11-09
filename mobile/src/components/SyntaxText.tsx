/**
 * [INPUT]: 依赖 lib/highlight 的 CodeLine/Token 与 ui/theme 的语法配色。
 * [OUTPUT]: 把高亮结果渲染成 RN 的 Text 片段；整段与逐行两种形态。
 * [POS]: Markdown 代码块与工作区预览共用的着色层，只做颜色映射，不含解析逻辑。
 * [PROTOCOL]: 未识别语言时 highlight 返回 null，调用方回退纯文本；本组件不猜语言。
 */

import React, { useMemo } from 'react';
import { Text } from 'react-native';

import {
  highlight,
  type CodeLine,
  type Token,
  type TokenKind,
} from '../lib/highlight';
import type { Palette } from '../ui/palettes';
import type { Theme } from '../ui/theme';

/**
 * 着色档 → 调色板键。
 *
 * 刻意 1:1，不留「两档共用一色」：共用会让字符串和数字看起来是同一类东西，
 * 读代码时反而要猜。plain 用正文色，未着色的括号与空格不会突然变灰。
 */
const COLOR_KEY: Record<TokenKind, keyof Palette> = {
  plain: 'text',
  comment: 'syntaxComment',
  string: 'syntaxString',
  number: 'syntaxNumber',
  keyword: 'syntaxKeyword',
  type: 'syntaxType',
  function: 'syntaxFunction',
  tag: 'syntaxTag',
  attr: 'syntaxAttr',
  operator: 'syntaxOperator',
};

export type SyntaxColors = Record<TokenKind, string>;

/** 按当前主题算一份查表；渲染时只做属性读取，不重复判断主题。 */
export function syntaxColors(theme: Theme): SyntaxColors {
  const colors = {} as SyntaxColors;
  for (const kind of Object.keys(COLOR_KEY) as TokenKind[]) {
    colors[kind] = theme.color[COLOR_KEY[kind]];
  }
  return colors;
}

/**
 * 高亮并缓存。
 *
 * 对话是流式的：每来一个字符整条消息重渲染一次。没有这层缓存，
 * 上面几段早已稳定的代码块会跟着被反复 tokenize，白烧主线程。
 */
export function useCodeLines(
  code: string,
  lang: string | null | undefined,
): CodeLine[] | null {
  return useMemo(() => highlight(code, lang), [code, lang]);
}

/** 一行里的片段；调用方负责把它放进带等宽样式的 <Text>。 */
export function tokenSpans(
  tokens: Token[],
  colors: SyntaxColors,
  keyPrefix: string,
): React.ReactNode[] {
  return tokens.map((token, index) => (
    <Text key={`${keyPrefix}-${index}`} style={{ color: colors[token.kind] }}>
      {token.text}
    </Text>
  ));
}

/** 整段代码：行间补 \n，整块仍是一个 Text，可以一次选中复制。 */
export function codeTextChildren(
  lines: CodeLine[],
  colors: SyntaxColors,
): React.ReactNode[] {
  const children: React.ReactNode[] = [];
  lines.forEach((line, index) => {
    if (index > 0) children.push('\n');
    children.push(...tokenSpans(line.tokens, colors, `l${index}`));
  });
  return children;
}
