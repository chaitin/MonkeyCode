/**
 * [INPUT]: 依赖 prismjs 与其语言包（纯 JS，无原生代码）。
 * [OUTPUT]: 把源码切成按行组织的 token，供渲染层着色。
 * [POS]: 代码高亮的唯一入口；工作区预览与 Markdown 代码块共用。
 * [PROTOCOL]: 选型理由（不再另设文档，改动前先读这一节）：
 *             - 不用 Skia / shiki-engine：它们带原生代码，鸿蒙（RNOH）要另做适配
 *             - 不用 shiki：纯 ESM + engines.node>=20，Metro 与 Hermes 风险高
 *             - 不用 react-native-syntax-highlighter：最后一次发布是 2019 年
 *             Prism 的 tokenize() 直接返回嵌套 token 数组，正好是 RN 需要的形式，
 *             不必先产出 HTML 再解析。核心与所需语言包都不含 lookbehind /
 *             unicode property escapes，Hermes 上可安全使用。
 *             已引入的语言见下方 import；新增语言要同时补 normalizeLanguage 的别名表。
 */

import Prism from 'prismjs';
// 语言包是副作用导入：prism.js 会把 Prism 挂到全局，这些文件按该全局扩展语法表。
// 顺序要紧：clike / javascript 已内置在 prism.js 里，其余可自由导入。
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-diff';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-kotlin';
import 'prismjs/components/prism-swift';
import 'prismjs/components/prism-csharp';
// ini 覆盖 .ini / .toml / .conf 这类配置文件——后端与部署脚本里出现频率不低
import 'prismjs/components/prism-ini';

/**
 * 超过这个长度就按纯文本渲染。
 *
 * 十万字符的 tokenize 在 Hermes 上要几百毫秒，会直接卡住滚动；
 * 而这么大的代码块读者也不会逐行看。
 */
const MAX_HIGHLIGHT_LENGTH = 50000;

/**
 * 着色类别。
 *
 * 刻意归成这几档而不是照搬 Prism 的几十种类型：
 * 主题里只有五种颜色可用（关键字、字符串、注释、数字/常量、类型/函数），
 * 再多就会变成「一片彩色」，反而更难读。
 */
export type TokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'type'
  | 'function'
  | 'tag'
  | 'attr'
  | 'operator';

/** Prism 类型 → 我们的一档。未列出的都按 plain。 */
const KIND_MAP: Record<string, TokenKind> = {
  comment: 'comment',
  prolog: 'comment',
  doctype: 'comment',
  cdata: 'comment',

  string: 'string',
  char: 'string',
  'template-string': 'string',
  // 模板字符串里的 ${...} 表达式按正文着色：否则 `id` 会跟着字符串一起变绿，
  // 读代码时会把变量误当成字面量
  interpolation: 'plain',
  'interpolation-punctuation': 'operator',
  'attr-value': 'string',
  regex: 'string',

  number: 'number',
  boolean: 'number',
  constant: 'number',
  symbol: 'number',
  // 注解/装饰器看起来更像类型注解，用同一档颜色
  annotation: 'type',

  keyword: 'keyword',
  'control-flow': 'keyword',
  builtin: 'keyword',
  important: 'keyword',
  atrule: 'keyword',
  'class-name': 'type',
  'maybe-class-name': 'type',
  namespace: 'type',
  generic: 'type',

  function: 'function',
  'function-name': 'function',
  method: 'function',
  'maybe-function': 'function',

  tag: 'tag',
  selector: 'tag',

  attr: 'attr',
  property: 'attr',
  'attr-name': 'attr',
  key: 'attr',
  variable: 'attr',
  parameter: 'attr',

  operator: 'operator',
  entity: 'operator',
  punctuation: 'plain',
};

/** 语言别名归一；认不出返回 null（退化为纯文本，不假装高亮）。 */
export function normalizeLanguage(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/^language-/, '');
  const alias: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    jsonc: 'json',
    golang: 'go',
    py: 'python',
    py3: 'python',
    rs: 'rust',
    kt: 'kotlin',
    kts: 'kotlin',
    sh: 'bash',
    zsh: 'bash',
    shell: 'bash',
    console: 'bash',
    yml: 'yaml',
    htm: 'markup',
    html: 'markup',
    xml: 'markup',
    svg: 'markup',
    vue: 'markup',
    md: 'markdown',
    scss: 'css',
    less: 'css',
    patch: 'diff',
    cc: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    h: 'c',
    cs: 'csharp',
    csharp: 'csharp',
    toml: 'ini',
    ini: 'ini',
    conf: 'ini',
  };
  return alias[key] ?? key;
}

/** 扩展名 → Prism 语言名；工作区预览用它。 */
export function languageOfPath(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot < 0) {
    // 无扩展名的常见文件按内容形态给一个
    const bare: Record<string, string> = {
      Dockerfile: 'bash',
      Makefile: 'bash',
      '.gitignore': 'bash',
      '.npmrc': 'ini',
      '.prettierrc': 'json',
      '.eslintrc': 'json',
    };
    return bare[name] ?? null;
  }
  return normalizeLanguage(name.slice(dot + 1));
}

/** 该语言是否有可用的语法定义。 */
export function isHighlighted(lang: string | null | undefined): boolean {  const key = normalizeLanguage(lang);
  if (!key) return false;
  return Boolean(Prism.languages[key]);
}

/** 一行里的一个着色片段。 */
export interface Token {
  text: string;
  kind: TokenKind;
}

export interface CodeLine {
  /** 行号，从 1 开始 */
  no: number;
  tokens: Token[];
}

/** Prism token 的形状（子集）；它的 content 可能是字符串或嵌套数组。 */
interface PrismTokenLike {
  type: string;
  content: string | PrismTokenLike[];
  alias?: string | string[];
}

/**
 * 把 Prism 的嵌套 token 摊平成线性列表。
 *
 * 嵌套是 Prism 表达「字符串里的插值」「标签里的属性」的方式；
 * 渲染层只需要「这段文字是什么颜色」，所以摊平时取最内层类型：
 * 内层更具体（`template-string` 里嵌 `interpolation`），
 * 保留外层会让整段字符串只有一个颜色。
 *
 * 但「最内层」不等于「默认无色」：像 markup 的 `tag` 里套 `punctuation` 与裸字符串，
 * 裸字符串必须继承外层 tag 的档，否则 `<div>` 的 `div` 会掉成正文色。
 */
export function flattenTokens(
  tokens: Array<string | PrismTokenLike>,
  out: Token[] = [],
  inherited: TokenKind = 'plain',
): Token[] {
  for (const token of tokens) {
    if (typeof token === 'string') {
      push(out, token, inherited);
      continue;
    }
    const kind = KIND_MAP[token.type] ?? inherited;
    if (typeof token.content === 'string') {
      push(out, token.content, kind);
    } else {
      flattenTokens(token.content, out, kind);
    }
  }
  return out;
}

/** 相邻同色片段合并：渲染时少很多 Text 节点。 */
function push(out: Token[], text: string, kind: TokenKind): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
    return;
  }
  out.push({ text, kind });
}

/** 把带换行的线性 token 列表切成行。 */
export function splitLines(tokens: Token[]): CodeLine[] {
  const lines: CodeLine[] = [{ no: 1, tokens: [] }];
  let current = lines[0];

  for (const token of tokens) {
    const pieces = token.text.split('\n');
    for (let i = 0; i < pieces.length; i += 1) {
      if (i > 0) {
        current = { no: current.no + 1, tokens: [] };
        lines.push(current);
      }
      if (pieces[i]) current.tokens.push({ text: pieces[i], kind: token.kind });
    }
  }
  return lines;
}

/**
 * 高亮一段源码。
 *
 * 语言认不出（或 Prism 没有该语法）时返回 null，调用方按纯文本渲染。
 * 这比「猜一个语言涂色」诚实：涂错颜色会误导阅读。
 * 同理，超长内容也退回纯文本——一次 tokenize 十万字符会卡住 JS 线程，
 * 而这么大的文件本来也没人逐行阅读。
 */
export function highlight(
  code: string,
  lang: string | null | undefined,
): CodeLine[] | null {
  const key = normalizeLanguage(lang);
  const grammar = key ? Prism.languages[key] : undefined;
  if (!grammar) return null;
  if (code.length > MAX_HIGHLIGHT_LENGTH) return null;

  const normalized = code.replace(/\r\n/g, '\n');
  const tokens = Prism.tokenize(normalized, grammar) as Array<
    string | PrismTokenLike
  >;
  return splitLines(flattenTokens(tokens));
}

/** 高亮结果里的纯文本（测试与「复制」用）。 */
export function textOf(lines: CodeLine[] | null): string {
  if (!lines) return '';
  return lines
    .map(line => line.tokens.map(token => token.text).join(''))
    .join('\n');
}
