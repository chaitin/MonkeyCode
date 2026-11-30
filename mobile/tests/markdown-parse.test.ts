/**
 * [INPUT]: 依赖 src/components/markdown/parse 的纯解析函数。
 * [OUTPUT]: 覆盖段落、标题、粗体、行内代码、代码块(带语言)、列表、表格与不闭合标记的容错；
 *           以及 parseMarkdown 的跨调用缓存身份。
 * [POS]: Markdown 子集的语法回归；不渲染组件，只断言 token。
 * [PROTOCOL]: 支持范围见 parse.ts 头部；未知语法原样保留为文本。
 */

import {
  clearMarkdownCache,
  inlineText,
  parseInline,
  parseMarkdown,
} from '../src/components/markdown/parse';
import type { BlockToken, ListItem } from '../src/components/markdown/parse';

function itemSpans(item: ListItem) {
  const block = item.blocks[0];
  return block.type === 'paragraph' ? block.spans : [];
}
function quoteSpans(block: BlockToken) {
  const first = block.type === 'quote' ? block.blocks[0] : null;
  return first?.type === 'paragraph' ? first.spans : [];
}

/** 取出块序列的类型，便于整体断言结构。 */
function kinds(blocks: BlockToken[]): string[] {
  return blocks.map(block => block.type);
}

describe('段落', () => {
  it('单行成段', () => {
    const blocks = parseMarkdown('你好');
    expect(kinds(blocks)).toEqual(['paragraph']);
    expect(
      inlineText(
        (blocks[0] as Extract<BlockToken, { type: 'paragraph' }>).spans,
      ),
    ).toBe('你好');
  });

  it('连续非空行按 CommonMark 软换行合并成一段', () => {
    const blocks = parseMarkdown('第一行\n第二行');
    expect(blocks).toHaveLength(1);
    expect(
      inlineText(
        (blocks[0] as Extract<BlockToken, { type: 'paragraph' }>).spans,
      ),
    ).toBe('第一行 第二行');
  });

  it('空行分段落', () => {
    expect(kinds(parseMarkdown('a\n\nb'))).toEqual(['paragraph', 'paragraph']);
  });

  it('空文本不产生块', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('\n\n  \n')).toEqual([]);
  });
});

/*
  公式：markdown-it 本身不认 $，规则由 parse.ts 自己挂。
  这里只断言 token，渲染见 markdown-render.test.tsx 与 latex.test.ts。
*/
describe('公式', () => {
  function spansOf(blocks: BlockToken[]) {
    const first = blocks[0];
    return first?.type === 'paragraph' ? first.spans : [];
  }

  it('行内 $…$ 切成 math token，前后文字保留', () => {
    const spans = spansOf(parseMarkdown('设 $x^2$ 为变量'));
    expect(spans.map(span => span.type)).toEqual(['text', 'math', 'text']);
    expect(spans[1]).toEqual({ type: 'math', tex: 'x^2' });
  });

  it('转义括号写法与 $…$ 等价', () => {
    const spans = spansOf(parseMarkdown('设 \\(x\\) 为变量'));
    expect(spans[1]).toEqual({ type: 'math', tex: 'x' });
  });

  it('单行 $$…$$ 是块级公式', () => {
    expect(parseMarkdown('$$E=mc^2$$')).toEqual([
      { type: 'math', tex: 'E=mc^2', display: true },
    ]);
  });

  it('多行 $$ 块保留换行与缩进', () => {
    const blocks = parseMarkdown(['$$', '\\int_0^1 x dx', '$$'].join('\n'));
    expect(kinds(blocks)).toEqual(['math']);
    expect(blocks[0]).toEqual({
      type: 'math',
      tex: '\\int_0^1 x dx',
      display: true,
    });
  });

  it('方括号写法也是块级公式', () => {
    expect(parseMarkdown(['\\[', 'a+b', '\\]'].join('\n'))).toEqual([
      { type: 'math', tex: 'a+b', display: true },
    ]);
  });

  it('货币写法不当公式：$5 和 $10、$ 5 $', () => {
    expect(spansOf(parseMarkdown('$5 和 $10'))).toEqual([
      { type: 'text', text: '$5 和 $10' },
    ]);
    expect(spansOf(parseMarkdown('$ 5 $'))).toEqual([
      { type: 'text', text: '$ 5 $' },
    ]);
  });

  it('转义的美元符号不开启公式', () => {
    expect(spansOf(parseMarkdown('价格 \\$5'))).toEqual([
      { type: 'text', text: '价格 $5' },
    ]);
  });

  it('未闭合的 $ 原样保留', () => {
    expect(spansOf(parseMarkdown('设 $x 为变量'))).toEqual([
      { type: 'text', text: '设 $x 为变量' },
    ]);
  });

  it('$$ 后面还有文字时按普通段落处理，不吞掉后文', () => {
    const blocks = parseMarkdown('$$ x $$ 后面');
    expect(kinds(blocks)).toEqual(['paragraph']);
    expect(inlineText(spansOf(blocks))).toBe('$$ x $$ 后面');
  });

  it('公式能和列表、引用共存', () => {
    const blocks = parseMarkdown(['- 设 $x$ 为变量', '', '> $$a$$'].join('\n'));
    expect(kinds(blocks)).toEqual(['list', 'quote']);
  });
});

describe('标题', () => {
  it('按 # 数量分级', () => {
    const blocks = parseMarkdown('# 一级\n## 二级\n### 三级');
    expect(
      blocks.map(block => (block.type === 'heading' ? block.level : 0)),
    ).toEqual([1, 2, 3]);
  });

  it('标题内的行内标记仍解析', () => {
    const blocks = parseMarkdown('## 用 `pnpm` 装');
    const heading = blocks[0];
    expect(heading.type).toBe('heading');
    if (heading.type !== 'heading') return;
    expect(heading.spans.map(span => span.type)).toEqual([
      'text',
      'code',
      'text',
    ]);
  });

  it('# 后没有空格不算标题', () => {
    expect(kinds(parseMarkdown('#不是标题'))).toEqual(['paragraph']);
  });
});

describe('粗体与行内代码', () => {
  it('解析 **粗体**', () => {
    const spans = parseInline('前 **粗** 后');
    expect(spans.map(span => span.type)).toEqual(['text', 'strong', 'text']);
    const strong = spans[1];
    expect(strong.type).toBe('strong');
    if (strong.type !== 'strong') return;
    expect(inlineText(strong.children)).toBe('粗');
  });

  it('解析 `行内代码`', () => {
    const spans = parseInline('跑 `npm test` 即可');
    expect(spans.map(span => span.type)).toEqual(['text', 'code', 'text']);
    expect(spans[1]).toEqual({ type: 'code', text: 'npm test' });
  });

  it('粗体内的行内代码也解析', () => {
    const spans = parseInline('**执行 `ls` 吧**');
    const strong = spans[0];
    expect(strong.type).toBe('strong');
    if (strong.type !== 'strong') return;
    expect(strong.children.map(child => child.type)).toEqual([
      'text',
      'code',
      'text',
    ]);
  });

  it('代码里的 ** 不当粗体', () => {
    const spans = parseInline('`a**b`');
    expect(spans).toEqual([{ type: 'code', text: 'a**b' }]);
  });
});

describe('围栏代码块', () => {
  it('带语言名的代码块', () => {
    const blocks = parseMarkdown('```bash\nfdisk -l\ndf -hT\n```');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: 'code',
      lang: 'bash',
      code: 'fdisk -l\ndf -hT',
    });
  });

  it('无语言名时 lang 为空串', () => {
    const blocks = parseMarkdown('```\nplain\n```');
    expect(blocks[0]).toEqual({ type: 'code', lang: '', code: 'plain' });
  });

  it('代码块内的 Markdown 不被解析', () => {
    const blocks = parseMarkdown('```md\n# 不是标题\n**不是粗体**\n```');
    expect(blocks[0]).toEqual({
      type: 'code',
      lang: 'md',
      code: '# 不是标题\n**不是粗体**',
    });
  });

  it('前后段落与代码块分开', () => {
    expect(kinds(parseMarkdown('前\n```js\ncode\n```\n后'))).toEqual([
      'paragraph',
      'code',
      'paragraph',
    ]);
  });

  it('未闭合的围栏：其后内容全部当代码块', () => {
    const blocks = parseMarkdown('```ts\nconst a = 1;');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: 'code',
      lang: 'ts',
      code: 'const a = 1;',
    });
  });

  it('~~~ 围栏也能开合，且不被 ``` 关掉', () => {
    const blocks = parseMarkdown('~~~js\nconst a = "```";\n~~~');
    expect(blocks[0]).toEqual({
      type: 'code',
      lang: 'js',
      code: 'const a = "```";',
    });
  });
});

describe('列表', () => {
  it('无序列表', () => {
    const blocks = parseMarkdown('- a\n- b\n- c');
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(3);
    expect(list.items.map(item => inlineText(itemSpans(item)))).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('有序列表保留起始序号', () => {
    const blocks = parseMarkdown('3. 三\n4. 四');
    const list = blocks[0];
    expect(list.type).toBe('list');
    if (list.type !== 'list') return;
    expect(list.ordered).toBe(true);
    expect(list.start).toBe(3);
    expect(list.items).toHaveLength(2);
  });

  it('列表项里的行内代码与粗体', () => {
    const blocks = parseMarkdown('- 跑 `npm test`\n- **重要**');
    const list = blocks[0];
    if (list.type !== 'list') return;
    expect(itemSpans(list.items[0]).map(token => token.type)).toEqual([
      'text',
      'code',
    ]);
    expect(itemSpans(list.items[1])[0].type).toBe('strong');
  });

  it('列表后的段落不被吞进列表', () => {
    const blocks = parseMarkdown('- a\n\n收尾段落');
    expect(kinds(blocks)).toEqual(['list', 'paragraph']);
  });

  it('列表内的空行后仍是列表项时保持同一列表', () => {
    const blocks = parseMarkdown('- a\n\n- b');
    expect(kinds(blocks)).toEqual(['list']);
    const list = blocks[0];
    if (list.type !== 'list') return;
    expect(list.items).toHaveLength(2);
  });
});

describe('表格', () => {
  const source =
    '| 虚拟机磁盘 | 先扩大虚拟磁盘… |\n| --- | --- |\n| Docker | 通常应从宿主机… |';

  it('两列表格：表头 + 行', () => {
    const blocks = parseMarkdown(source);
    expect(blocks).toHaveLength(1);
    const table = blocks[0];
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.header.map(cell => inlineText(cell))).toEqual([
      '虚拟机磁盘',
      '先扩大虚拟磁盘…',
    ]);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].map(cell => inlineText(cell))).toEqual([
      'Docker',
      '通常应从宿主机…',
    ]);
  });

  it('对齐标记（:---:）也能识别', () => {
    const blocks = parseMarkdown('| a | b |\n| :--- | ---: |\n| 1 | 2 |');
    expect(blocks[0].type).toBe('table');
  });

  it('单元内的行内代码', () => {
    const blocks = parseMarkdown('| a |\n| --- |\n| `x` |');
    const table = blocks[0];
    if (table.type !== 'table') return;
    expect(table.rows[0][0].map(token => token.type)).toEqual(['code']);
  });

  it('列数不一致的行补齐到表头列数', () => {
    const blocks = parseMarkdown('| a | b |\n| --- | --- |\n| 只有一列 |');
    const table = blocks[0];
    if (table.type !== 'table') return;
    expect(table.rows[0]).toHaveLength(2);
    expect(inlineText(table.rows[0][1])).toBe('');
  });

  it('没有分隔行的竖线按普通段落', () => {
    const blocks = parseMarkdown('| a | b |\n下一行不是分隔');
    expect(kinds(blocks)).toEqual(['paragraph']);
  });

  it('表头列数与分隔行列数不符时降级成段落', () => {
    const blocks = parseMarkdown('| a | b | c |\n| --- | --- |\n| 1 | 2 |');
    expect(kinds(blocks)).toEqual(['paragraph']);
  });
});

describe('容错', () => {
  it('不闭合的粗体保留 ** 与原文', () => {
    expect(inlineText(parseInline('前面 **没闭合'))).toBe('前面 **没闭合');
  });

  it('不闭合的行内代码保留反引号', () => {
    expect(inlineText(parseInline('执行 `npm test'))).toBe('执行 `npm test');
  });

  it('空粗体与空代码不当标记', () => {
    expect(parseInline('****')).toEqual([{ type: 'text', text: '****' }]);
    expect(inlineText(parseInline('``'))).toBe('``');
  });

  it('斜体与链接由标准解析器识别', () => {
    const spans = parseInline('*斜* [链接](http://a)');
    expect(spans.map(token => token.type)).toEqual(['em', 'text', 'link']);
    expect(inlineText(spans)).toBe('斜 链接');
  });

  it('支持 Setext 标题', () => {
    expect(kinds(parseMarkdown('标题\n==='))).toEqual(['heading']);
  });

  it('引用行解析成 quote 块', () => {
    const blocks = parseMarkdown('> 引用一行');
    expect(kinds(blocks)).toEqual(['quote']);
    const [block] = blocks;
    expect(block.type === 'quote' ? inlineText(quoteSpans(block)) : null).toBe(
      '引用一行',
    );
  });

  it('连续引用行合成一段，行内标记照常解析', () => {
    const blocks = parseMarkdown('> 第一行\n> 第二行 `代码`');
    expect(kinds(blocks)).toEqual(['quote']);
    const [block] = blocks;
    expect(block.type === 'quote' ? inlineText(quoteSpans(block)) : null).toBe(
      '第一行 第二行 代码',
    );
  });

  it('引用后面跟普通段落会断块', () => {
    expect(kinds(parseMarkdown('> 引用\n\n正文'))).toEqual([
      'quote',
      'paragraph',
    ]);
  });

  it('没有空格的 > 也认', () => {
    expect(kinds(parseMarkdown('>紧凑引用'))).toEqual(['quote']);
  });

  it('混合文档按顺序切块', () => {
    const blocks = parseMarkdown(
      [
        '# 标题',
        '段落',
        '',
        '```js',
        'code',
        '```',
        '',
        '- a',
        '- b',
        '',
        '| x | y |',
        '| --- | --- |',
        '| 1 | 2 |',
      ].join('\n'),
    );
    expect(kinds(blocks)).toEqual([
      'heading',
      'paragraph',
      'code',
      'list',
      'table',
    ]);
  });

  it('CRLF 换行等价于 LF', () => {
    const blocks = parseMarkdown('```js\r\ncode\r\n```');
    expect(blocks[0]).toEqual({ type: 'code', lang: 'js', code: 'code' });
  });
});

/*
  解析缓存：切换会话时列表整体重建，组件 memo 全部失效，
  只有这层按源文本的缓存还能命中。断言「同一段文本返回同一个数组」，
  命中与内容无关（内容由上面的用例覆盖）。
*/
describe('解析缓存', () => {
  beforeEach(() => clearMarkdownCache());

  it('同一段文本返回同一个数组实例', () => {
    const source = '# 标题\n\n正文 **粗体**';
    expect(parseMarkdown(source)).toBe(parseMarkdown(source));
  });

  it('不同文本各自独立', () => {
    const a = parseMarkdown('甲');
    const b = parseMarkdown('乙');
    expect(a).not.toBe(b);
    expect(inlineText((a[0] as Extract<BlockToken, { type: 'paragraph' }>).spans)).toBe('甲');
    expect(inlineText((b[0] as Extract<BlockToken, { type: 'paragraph' }>).spans)).toBe('乙');
  });

  it('空白文本不进缓存，也不会互相污染', () => {
    expect(parseMarkdown('   ')).toEqual([]);
    expect(parseMarkdown('   ')).toEqual([]);
  });

  it('清空缓存后重新解析，内容不变', () => {
    const source = '- 一\n- 二';
    const first = parseMarkdown(source);
    clearMarkdownCache();
    const again = parseMarkdown(source);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});
