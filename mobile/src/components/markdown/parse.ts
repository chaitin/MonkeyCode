/**
 * [INPUT]: 依赖纯字符串处理，不依赖 React Native。
 * [OUTPUT]: 把 Markdown 文本切成块级 token（段落/标题/代码块/列表/表格）与行内 token。
 * [POS]: Markdown 渲染的第一段；Render.tsx 只负责把 token 画出来。
 * [PROTOCOL]: 只支持 13.3 要求的子集；不闭合标记降级为纯文本，未知语法原样保留。
 */

/** 行内 token：粗体可嵌套行内代码，代码内不再解析。 */
export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineToken[] }
  | { type: 'code'; text: string };

/** 块级 token。表格行内仍走 InlineToken。 */
export type BlockToken =
  | { type: 'paragraph'; spans: InlineToken[] }
  | { type: 'heading'; level: number; spans: InlineToken[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; start: number; items: InlineToken[][] }
  | { type: 'table'; header: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'quote'; spans: InlineToken[] };

/** 围栏：``` 或 ~~~，允许缩进；语言名取 info 第一段。 */
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
/** ATX 标题：# 到 ######，后接空格。 */
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
/** 无序列表项：- * + 后接空格。 */
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
/** 有序列表项：1. 或 1)。 */
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
/** 表格分隔行：| --- | :---: |。 */
const TABLE_DIVIDER = /^\s*\|?(\s*:?-{1,}:?\s*\|)+(\s*:?-{1,}:?\s*)?\|?\s*$/;
/** 引用行：`> ` 开头；后面可以没有空格（`>引用`）。 */
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/**
 * 解析行内标记。
 * 只认 `**粗体**` 与 `` `代码` ``；其余 `*`、`_`、`[链接]` 原样当文本，
 * 因为「不认识就照抄」比「猜错了改字」安全。
 */
export function parseInline(text: string, allowStrong = true): InlineToken[] {
  const tokens: InlineToken[] = [];
  let buffer = '';
  let index = 0;

  const flush = (): void => {
    if (buffer) {
      tokens.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (index < text.length) {
    const char = text[index];

    if (char === '`') {
      const end = text.indexOf('`', index + 1);
      // 不闭合的行内代码：整段按原文保留，不吞掉后面的内容
      if (end === -1) {
        buffer += text.slice(index);
        break;
      }
      const code = text.slice(index + 1, end);
      if (!code) {
        buffer += '``';
        index = end + 1;
        continue;
      }
      flush();
      tokens.push({ type: 'code', text: code });
      index = end + 1;
      continue;
    }

    if (allowStrong && char === '*' && text[index + 1] === '*') {
      const end = text.indexOf('**', index + 2);
      // 不闭合的粗体：保留 ** 与后续原文
      if (end === -1) {
        buffer += text.slice(index);
        break;
      }
      const inner = text.slice(index + 2, end);
      if (!inner) {
        buffer += '**';
        index += 2;
        continue;
      }
      flush();
      // 内部只解析行内代码，避免 ** 里再套 ** 时无限递归
      tokens.push({ type: 'strong', children: parseInline(inner, false) });
      index = end + 2;
      continue;
    }

    buffer += char;
    index += 1;
  }

  flush();
  return tokens;
}

/** 把行内 token 展平成纯文本，用于复制、无障碍标签与测试断言。 */
export function inlineText(tokens: InlineToken[]): string {
  let text = '';
  for (const token of tokens) {
    if (token.type === 'text') text += token.text;
    else if (token.type === 'code') text += token.text;
    else text += inlineText(token.children);
  }
  return text;
}

/** 按未转义的 | 切表格行，去掉首尾空单元。 */
function splitRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed
    .split('|')
    .map(cell => cell.trim());
}

/** 表格分隔行决定列数；列数对不上时整块降级成段落。 */
function dividerColumns(line: string): number | null {
  if (!TABLE_DIVIDER.test(line)) return null;
  const cells = splitRow(line);
  if (cells.length === 0) return null;
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
  }
  return cells.length;
}

function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line) ||
    QUOTE.test(line)
  );
}

/**
 * 把整段 Markdown 解析成块序列。
 *
 * 容错约定：
 * - 未闭合的围栏 → 其后所有内容当作代码块（比丢掉半屏内容好）；
 * - 表格列数不一致 → 该块按普通段落渲染；
 * - 认不出的行 → 归入段落。
 */
export function parseMarkdown(source: string): BlockToken[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BlockToken[] = [];
  let index = 0;

  const pushParagraph = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed) blocks.push({ type: 'paragraph', spans: parseInline(trimmed) });
  };

  while (index < lines.length) {
    const line = lines[index];

    // 空行只是分隔，不产生 token
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const info = fence[2] ?? '';
      const lang = info.trim().split(/\s+/)[0] ?? '';
      const body: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index];
        // 同种围栏才闭合（``` 不会被 ~~~ 关掉），且长度不小于开启者
        if (
          candidate.trim().startsWith(marker[0].repeat(marker.length)) &&
          candidate.trim().replace(/[`~]/g, '') === ''
        ) {
          index += 1;
          break;
        }
        body.push(candidate);
        index += 1;
      }
      blocks.push({ type: 'code', lang, code: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        spans: parseInline(heading[2]),
      });
      index += 1;
      continue;
    }

    // 表格必须先看下一行是不是分隔行，否则 | 只是正文里的普通字符
    if (line.includes('|') && index + 1 < lines.length) {
      const columns = dividerColumns(lines[index + 1]);
      if (columns !== null) {
        const headerCells = splitRow(line);
        if (headerCells.length === columns) {
          const header = headerCells.map(cell => parseInline(cell));
          const rows: InlineToken[][][] = [];
          index += 2;
          while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
            const cells = splitRow(lines[index]);
            // 列数对不上：补齐或截断，保证每行单元数一致
            while (cells.length < columns) cells.push('');
            rows.push(cells.slice(0, columns).map(cell => parseInline(cell)));
            index += 1;
          }
          blocks.push({ type: 'table', header, rows });
          continue;
        }
      }
    }

    // 引用：连续的 `>` 行合成一段，行内标记照常解析
    const quote = QUOTE.exec(line);
    if (quote) {
      const body: string[] = [];
      while (index < lines.length) {
        const matched = QUOTE.exec(lines[index]);
        if (!matched) break;
        body.push(matched[1]);
        index += 1;
      }
      const text = body.join('\n').trim();
      if (text) blocks.push({ type: 'quote', spans: parseInline(text) });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = ordered !== null;
      const start = ordered ? Number.parseInt(ordered[2], 10) : 1;
      const items: InlineToken[][] = [];
      while (index < lines.length) {
        const current = lines[index];
        if (!current.trim()) {
          // 列表内的空行后面若还是列表项，继续同一列表；否则结束
          const next = lines[index + 1];
          if (next && (isOrdered ? ORDERED.test(next) : BULLET.test(next))) {
            index += 1;
            continue;
          }
          break;
        }
        const matched = isOrdered ? ORDERED.exec(current) : BULLET.exec(current);
        if (matched) {
          const content = isOrdered ? matched[3] : matched[3];
          items.push(parseInline(content));
          index += 1;
          continue;
        }
        // 缩进续行属于上一项
        if (/^\s{2,}\S/.test(current) && items.length > 0) {
          const last = items[items.length - 1];
          last.push(...parseInline(current.trim()));
          index += 1;
          continue;
        }
        break;
      }
      if (items.length > 0) {
        blocks.push(isOrdered ? { type: 'list', ordered: true, start, items } : { type: 'list', ordered: false, start, items });
      }
      continue;
    }

    // 段落：连续非空行，遇到下一个块起点就收尾
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (!current.trim()) break;
      if (paragraph.length > 0 && startsBlock(current)) break;
      paragraph.push(current.trim());
      index += 1;
    }
    pushParagraph(paragraph.join('\n'));
  }

  return blocks;
}
