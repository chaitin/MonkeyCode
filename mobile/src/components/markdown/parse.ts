/**
 * [INPUT]: markdown-it's CommonMark/GFM tokens (pure JavaScript).
 * [OUTPUT]: A native-renderer AST with nested lists, quotes, links, images and math;
 *           `parseMarkdown` also memoizes its result per source string.
 * [POS]: Markdown syntax boundary; rendering and navigation stay outside the parser.
 * [PROTOCOL]: HTML stays literal; unfinished fences remain readable while streaming.
 *             Cached block trees are shared, so callers must treat them as frozen:
 *             markdown-it parsing is the most expensive pure step in the app and
 *             re-parsing every visible message took ~180ms of the JS thread on each
 *             task switch (hitrace on ICL-AL20, Release build).
 */
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import { t } from '../../i18n';

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em' | 'strike'; children: InlineToken[] }
  | { type: 'link'; href: string; children: InlineToken[] }
  | { type: 'image'; src: string; alt: string }
  | { type: 'math'; tex: string };
export interface ListItem {
  blocks: BlockToken[];
  checked?: boolean;
}
export type TableAlignment = 'left' | 'center' | 'right' | undefined;
export type BlockToken =
  | { type: 'paragraph'; spans: InlineToken[] }
  | { type: 'heading'; level: number; spans: InlineToken[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | {
      type: 'table';
      header: InlineToken[][];
      rows: InlineToken[][][];
      alignments: TableAlignment[];
    }
  | { type: 'quote'; blocks: BlockToken[] }
  | { type: 'math'; tex: string; display: boolean }
  | { type: 'spacer' };

type Node = { token: Token; children: Node[] };
const parser = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false,
});

/*
  公式规则。

  markdown-it 只实现 CommonMark，$ 不是特殊字符，不挂规则就只能是普通文本。
  两条规则的分工：
    - 块级：$$ … $$ 与 \[ … \] 独占若干行，交给 Markdown 的块级排版；
    - 行内：$ … $ 与 \( … \) 不跨行，行内公式跨行基本是漏写闭合。

  行内规则放在 escape 之前：\( 要先于转义规则看到，否则 \( 已经被它当成
  转义括号吞掉；而 \$ 仍然由 escape 规则处理（这里只认 $ 和 \(）。
*/
parser.inline.ruler.before('escape', 'math_inline', mathInline);
parser.block.ruler.before('fence', 'math_block', mathBlock, {
  alt: ['paragraph', 'reference', 'blockquote', 'list'],
});

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

/**
 * 行内公式：$…$ 与 \(…\)。
 *
 * 三条拒绝条件都是为了别把普通文本当成公式：
 *   1. 开标记后、闭标记前不能是空白（"$ 5 $" 是人写的美元）；
 *   2. 闭标记后紧跟数字时按货币处理（"$5 和 $10"）；
 *   3. 不跨行，跨行多半是漏写闭合，硬撑成公式会把后面几段都吞掉。
 */
function mathInline(
  state: StateInline,
  silent: boolean,
): boolean {
  const src = state.src;
  const start = state.pos;
  const max = state.posMax;
  const code = src.charCodeAt(start);
  let open: string;
  let close: string;
  if (code === 0x24 /* $ */) {
    open = '$';
    close = '$';
  } else if (code === 0x5c /* \ */ && src.charCodeAt(start + 1) === 0x28 /* ( */) {
    open = '\\(';
    close = '\\)';
  } else {
    return false;
  }
  // $$ 属于块级公式，行内不接
  if (open === '$' && src.charCodeAt(start + 1) === 0x24) return false;

  let pos = start + open.length;
  if (pos >= max || isSpace(src.charCodeAt(pos))) return false;
  let end = -1;
  while (pos < max) {
    const ch = src.charCodeAt(pos);
    if (ch === 0x0a /* \n */) return false;
    if (src.startsWith(close, pos)) {
      if (isSpace(src.charCodeAt(pos - 1))) return false;
      if (open === '$') {
        const next = pos + 1 < max ? src.charCodeAt(pos + 1) : 0;
        if (next >= 0x30 && next <= 0x39) return false;
      }
      end = pos;
      break;
    }
    pos += 1;
  }
  if (end < 0) return false;
  const tex = src.slice(start + open.length, end);
  if (!tex.trim()) return false;
  if (silent) return true;
  state.push('math_inline', 'math', 0).content = tex;
  state.pos = end + close.length;
  return true;
}

/**
 * 块级公式：$$ … $$ 与 \[ … \]。
 *
 * 开标记必须在行首（缩进以内），闭标记要么同一行收尾且后面没有别的内容，
 * 要么单独占一行。这样 "$$ x $$ 后面还有话" 不会被当成公式，而是原样保留。
 */
function mathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (start + 2 > max) return false;
  const marker = state.src.slice(start, start + 2);
  if (marker !== '$$' && marker !== '\\[') return false;
  const close = marker === '$$' ? '$$' : '\\]';
  if (silent) return true;

  // 同一行收尾：$$ x $$
  const rest = state.src.slice(start + 2, max);
  const sameLine = rest.lastIndexOf(close);
  if (sameLine >= 0 && rest.slice(sameLine + close.length).trim() === '') {
    const tex = rest.slice(0, sameLine).trim();
    if (!tex) return false;
    state.push('math_block', 'math', 0).content = tex;
    state.line = startLine + 1;
    return true;
  }

  // 多行：闭标记必须单独占一行
  let nextLine = startLine;
  for (;;) {
    nextLine += 1;
    if (nextLine >= endLine) return false;
    if (state.sCount[nextLine] < state.blkIndent) return false;
    const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
    const lineMax = state.eMarks[nextLine];
    if (state.src.slice(lineStart, lineMax).trim() === close) break;
  }
  const tex = state
    .getLines(startLine + 1, nextLine, state.blkIndent, false)
    .trim();
  if (!tex) return false;
  state.push('math_block', 'math', 0).content = tex;
  state.line = nextLine + 1;
  return true;
}

function tree(tokens: Token[]): Node[] {
  const root: Node[] = [];
  const stack = [root];
  for (const token of tokens) {
    if (token.nesting === -1) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const node = { token, children: [] as Node[] };
    stack[stack.length - 1].push(node);
    if (token.nesting === 1) stack.push(node.children);
  }
  return root;
}

function inlines(nodes: Node[]): InlineToken[] {
  return nodes.flatMap<InlineToken>(({ token, children }) => {
    switch (token.type) {
      case 'strong_open':
        return [{ type: 'strong', children: inlines(children) }];
      case 'em_open':
        return [{ type: 'em', children: inlines(children) }];
      case 's_open':
        return [{ type: 'strike', children: inlines(children) }];
      case 'link_open':
        return [
          {
            type: 'link',
            href: token.attrGet('href') ?? '',
            children: inlines(children),
          },
        ];
      case 'image':
        return [
          {
            type: 'image',
            src: token.attrGet('src') ?? '',
            alt: token.content || t('c7.image'),
          },
        ];
      case 'code_inline':
        return [{ type: 'code', text: token.content }];
      case 'math_inline':
        return [{ type: 'math', tex: token.content }];
      case 'softbreak':
        return [{ type: 'text', text: ' ' }];
      case 'hardbreak':
        return [{ type: 'text', text: '\n' }];
      default:
        return children.length
          ? inlines(children)
          : token.content
          ? [{ type: 'text', text: token.content }]
          : [];
    }
  });
}
function spans(node: Node): InlineToken[] {
  const token = node.children.find(
    child => child.token.type === 'inline',
  )?.token;
  return inlines(tree(token?.children ?? []));
}
function descendants(node: Node, type: string): Node[] {
  return [
    ...(node.token.type === type ? [node] : []),
    ...node.children.flatMap(child => descendants(child, type)),
  ];
}
function listItem(node: Node): ListItem {
  const blocks = convert(node.children);
  const first = blocks[0];
  if (first?.type !== 'paragraph' || first.spans[0]?.type !== 'text')
    return { blocks };
  const marker = /^\[([ xX])\](?:[ \t]+|$)/.exec(first.spans[0].text);
  if (!marker) return { blocks };
  first.spans[0] = {
    type: 'text',
    text: first.spans[0].text.slice(marker[0].length),
  };
  return { blocks, checked: marker[1].toLowerCase() === 'x' };
}
function convert(nodes: Node[]): BlockToken[] {
  return nodes.flatMap<BlockToken>(node => {
    const { token, children } = node;
    switch (token.type) {
      case 'paragraph_open':
        return [{ type: 'paragraph', spans: spans(node) }];
      case 'heading_open':
        return [
          {
            type: 'heading',
            level: Number(token.tag.slice(1)),
            spans: spans(node),
          },
        ];
      case 'fence':
      case 'code_block':
        return [
          {
            type: 'code',
            lang: token.info.trim().split(/\s+/)[0] ?? '',
            code: token.content.replace(/\n$/, ''),
          },
        ];
      case 'bullet_list_open':
      case 'ordered_list_open':
        return [
          {
            type: 'list',
            ordered: token.type === 'ordered_list_open',
            start: Number(token.attrGet('start') ?? 1),
            items: children
              .filter(child => child.token.type === 'list_item_open')
              .map(listItem),
          },
        ];
      case 'blockquote_open':
        return [{ type: 'quote', blocks: convert(children) }];
      case 'math_block':
        return [{ type: 'math', tex: token.content, display: true }];
      case 'table_open': {
        const rows = descendants(node, 'tr_open').map(row =>
          row.children.filter(cell =>
            ['th_open', 'td_open'].includes(cell.token.type),
          ),
        );
        const header = rows[0] ?? [];
        return [
          {
            type: 'table',
            header: header.map(spans),
            rows: rows.slice(1).map(row => row.map(spans)),
            alignments: header.map(
              cell =>
                cell.token
                  .attrGet('style')
                  ?.match(
                    /text-align:(left|center|right)/,
                  )?.[1] as TableAlignment,
            ),
          },
        ];
      }
      // Preserve the app's no-divider visual language.
      case 'hr':
        return [{ type: 'spacer' }];
      default:
        return children.length
          ? convert(children)
          : token.content
          ? [
              {
                type: 'paragraph',
                spans: [{ type: 'text', text: token.content }],
              },
            ]
          : [];
    }
  });
}
export function parseInline(source: string): InlineToken[] {
  return inlines(tree(parser.parseInline(source, {})[0]?.children ?? []));
}
export function inlineText(tokens: InlineToken[]): string {
  return tokens
    .map(token =>
      'children' in token
        ? inlineText(token.children)
        : token.type === 'image'
        ? token.alt
        : token.type === 'math'
        ? `$${token.tex}$`
        : token.text,
    )
    .join('');
}
export function parseMarkdown(source: string): BlockToken[] {
  if (!source.trim()) return [];
  const cached = readCache(source);
  if (cached) return cached;
  let blocks: BlockToken[];
  try {
    blocks = convert(tree(parser.parse(source, {})));
  } catch {
    blocks = [{ type: 'paragraph', spans: [{ type: 'text', text: source }] }];
  }
  writeCache(source, blocks);
  return blocks;
}

/**
 * Per-renderer streaming projection. A table's unfinished final line is private
 * until EOL; EOF (including interruption) flushes it. Prose continues streaming.
 * Stream prefixes never fill the shared finalized-message AST cache.
 */
export function createStreamingMarkdownParser() {
  let previousPrefix: string | undefined;
  let pendingTable = false;
  let previous: BlockToken[] = [];
  let tables = new Map<string, { source: string; block: BlockToken }>();
  return (text: string, streaming: boolean): BlockToken[] => {
    const source = text.replace(/\r\n?/g, '\n');
    const boundary = source.lastIndexOf('\n') + 1;
    const prefix = source.slice(0, boundary);
    if (streaming && pendingTable && prefix === previousPrefix) return previous;
    previousPrefix = prefix;
    pendingTable = false;
    let blocks: BlockToken[];
    if (!streaming) blocks = parseMarkdown(text);
    else
      try {
        const tokens = parser.parse(source, {});
        const lines =
          source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
        pendingTable = tokens.some(
          token => token.type === 'table_open' && token.map?.[1] === lines,
        );
        blocks = convert(
          tree(
            pendingTable && boundary < source.length
              ? parser.parse(prefix, {})
              : tokens,
          ),
        );
      } catch {
        pendingTable = false;
        blocks = [
          { type: 'paragraph', spans: [{ type: 'text', text: source }] },
        ];
      }
    // Later prose must not remount/remeasure already committed tables, including
    // those inside quotes/lists. Only retain the current renderer's tables.
    const next = new Map<string, { source: string; block: BlockToken }>();
    const stabilize = (items: BlockToken[], path = ''): BlockToken[] =>
      items.map((block, i) => {
        const key = `${path}/${i}`;
        if (block.type === 'table') {
          const serialized = JSON.stringify(block);
          const cached = tables.get(key);
          const entry =
            cached?.source === serialized
              ? cached
              : { source: serialized, block };
          next.set(key, entry);
          return entry.block;
        }
        if (block.type === 'quote')
          return { ...block, blocks: stabilize(block.blocks, key) };
        if (block.type === 'list')
          return {
            ...block,
            items: block.items.map((item, j) => ({
              ...item,
              blocks: stabilize(item.blocks, `${key}/${j}`),
            })),
          };
        return block;
      });
    previous = stabilize(blocks);
    tables = next;
    return previous;
  };
}

/* ─────────────────────────── 解析结果缓存 ─────────────────────────── */

/**
 * 为什么缓存按「源文本」而不是按消息 id：
 *
 * 消息一旦定稿，正文就不会再变；切换会话时列表整体重建，
 * 组件的 memo 全部失效，只有这一层跨挂载的缓存还能命中。
 * 实测（ICL-AL20，Release 包）一次切换在 JS 线程上跑掉 91~185ms，
 * 其中绝大部分是把可见消息重新 markdown-it 解析一遍
 * —— 命中缓存后这段降到个位数毫秒。
 */
const CACHE_LIMIT = 200;
/** 单条超过这个长度的正文不进缓存：解析它本来就慢，留着只会挤掉小消息。 */
const CACHE_MAX_SOURCE = 64 * 1024;
const blockCache = new Map<string, BlockToken[]>();

function readCache(source: string): BlockToken[] | undefined {
  const hit = blockCache.get(source);
  if (hit === undefined) return undefined;
  // Map 保持插入序：命中后挪到队尾，队首就是最久未用的。
  blockCache.delete(source);
  blockCache.set(source, hit);
  return hit;
}

function writeCache(source: string, blocks: BlockToken[]): void {
  if (source.length > CACHE_MAX_SOURCE) return;
  blockCache.delete(source);
  blockCache.set(source, blocks);
  while (blockCache.size > CACHE_LIMIT) {
    const oldest = blockCache.keys().next();
    if (oldest.done) break;
    blockCache.delete(oldest.value);
  }
}

/** 清空解析缓存；测试与「退出登录后释放内存」时用。 */
export function clearMarkdownCache(): void {
  blockCache.clear();
}
