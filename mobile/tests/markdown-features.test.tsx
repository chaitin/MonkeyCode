import React from 'react';
import { Image, Linking, StyleSheet } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { Markdown } from '../src/components/markdown/Render';
import {
  parseInline,
  parseMarkdown,
  inlineText,
} from '../src/components/markdown/parse';
import { markdownUrl } from '../src/components/markdown/links';
import { tableColumnWidths } from '../src/components/markdown/layout';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { splitParagraphImages } from '../src/components/markdown/Inline';

let tree: Renderer.ReactTestRenderer;
async function render(text: string, serverUrl = 'https://work.test/team') {
  await act(async () => {
    tree = Renderer.create(
      <ThemeProvider mode="light">
        <Markdown text={text} serverUrl={serverUrl} />
      </ThemeProvider>,
    );
  });
}
const host = (id: string) =>
  tree.root.find(n => n.props.testID === id && typeof n.type === 'string');
const press = (id: string) =>
  tree.root
    .find(n => n.props.testID === id && typeof n.props.onPress === 'function')
    .props.onPress();
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  jest.restoreAllMocks();
});

it('keeps nested lists, multiple paragraphs and read-only task state', () => {
  const blocks = parseMarkdown('- [x] **已完成**\n  - 子任务\n\n- [ ] 未完成');
  expect(blocks[0].type).toBe('list');
  if (blocks[0].type !== 'list') return;
  expect(blocks[0].items.map(item => item.checked)).toEqual([true, false]);
  expect(blocks[0].items[0].blocks.map(block => block.type)).toEqual([
    'paragraph',
    'list',
  ]);
  const paragraph = blocks[0].items[0].blocks[0];
  expect(paragraph.type === 'paragraph' && inlineText(paragraph.spans)).toBe(
    '已完成',
  );
});
it('handles nested emphasis, struck text, escaped separators and table alignment', () => {
  expect(parseInline('**粗 *斜*** ~~删除~~').map(token => token.type)).toEqual([
    'strong',
    'text',
    'strike',
  ]);
  const table = parseMarkdown(
    '| 左 | 右 |\n| :--- | ---: |\n| a\\|b | `code` |',
  )[0];
  expect(table.type).toBe('table');
  if (table.type !== 'table') return;
  expect(table.alignments).toEqual(['left', 'right']);
  expect(inlineText(table.rows[0][0])).toBe('a|b');
});
it('keeps HTML literal and unsafe links inert', () => {
  expect(parseInline('<script>alert(1)</script>')).toEqual([
    { type: 'text', text: '<script>alert(1)</script>' },
  ]);
  expect(
    parseInline('[危险](javascript:alert(1))').some(
      token => token.type === 'link',
    ),
  ).toBe(false);
  for (const value of [
    // eslint-disable-next-line no-script-url -- intentionally rejected URL fixture
    'javascript:alert(1)',
    'data:image/png;base64,AA',
    'file:///tmp/x',
    'https://user:secret@work.test/',
  ])
    expect(markdownUrl(value, 'https://work.test')).toBeNull();
});
it('resolves origin-relative and server-prefixed links without losing their targets', () => {
  expect(markdownUrl('/docs', 'https://work.test/team')).toBe(
    'https://work.test/docs',
  );
  expect(markdownUrl('docs', 'https://work.test/team')).toBe(
    'https://work.test/team/docs',
  );
  expect(markdownUrl('mailto:help@work.test')).toBe('mailto:help@work.test');
  expect(markdownUrl('/docs')).toBeNull();
  expect(markdownUrl('mailto:help@work.test', undefined, true)).toBeNull();
});
it('opens the explicit href once even when the label is another URL', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await render('[https://label.test](https://target.test/path)');
  const links = tree.root.findAll(
    n => typeof n.type === 'string' && n.props.accessibilityRole === 'link',
  );
  expect(links).toHaveLength(1);
  await act(async () => {
    links[0].props.onPress();
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith('https://target.test/path');
});
it('preserves formatting around paragraph images without putting image blocks inside Text', () => {
  const parts = splitParagraphImages(
    parseInline('**前 ![截图](https://work.test/image.png) 后**'),
  );
  expect(parts).toHaveLength(3);
  expect('image' in parts[1] && parts[1].image.alt).toBe('截图');
  expect('spans' in parts[0] && parts[0].spans[0].type).toBe('strong');
  expect('spans' in parts[2] && parts[2].spans[0].type).toBe('strong');
});
it('shows image dimensions in proportion, opens preview, and provides a plain close action', async () => {
  await render('![截图](/image.png)');
  await act(async () => {
    host('markdown-image').props.onLoad({
      nativeEvent: { source: { width: 800, height: 400 } },
    });
  });
  const style = StyleSheet.flatten(host('markdown-image-open').props.style);
  expect(style.width / style.height).toBe(2);
  expect(host('markdown-image').props.source.uri).toBe(
    'https://work.test/image.png',
  );
  await act(async () => press('markdown-image-open'));
  expect(host('markdown-image-close')).toBeTruthy();
  await act(async () => press('markdown-image-close'));
  expect(
    tree.root.findAll(
      n =>
        n.props.testID === 'markdown-image-close' && typeof n.type === 'string',
    ),
  ).toHaveLength(0);
});
it('image load failures fall back to useful text and the next source can still load', async () => {
  await render('![截图](https://work.test/expired.png)');
  await act(async () => host('markdown-image').props.onError());
  expect(JSON.stringify(tree.toJSON())).toContain('图片暂时无法加载');
  await act(async () => {
    tree.update(<Markdown text="![新图](https://work.test/new.png)" />);
  });
  expect(tree.root.findAllByType(Image).length).toBeGreaterThan(0);
});
it('measures every table row before locking shared column widths', async () => {
  await render('| 短 | B |\n| --- | --- |\n| 很长的内容 | 值 |');
  await act(async () =>
    host('markdown-table-scroll').props.onLayout({
      nativeEvent: { layout: { width: 300 } },
    }),
  );
  await act(async () => {
    for (const [id, width] of [
      ['markdown-measure-cell-0-0', 60],
      ['markdown-measure-cell-0-1', 70],
      ['markdown-measure-cell-1-0', 200],
      ['markdown-measure-cell-1-1', 70],
    ] as const)
      host(id).props.onLayout({ nativeEvent: { layout: { width } } });
  });
  const header = StyleSheet.flatten(host('markdown-cell-0-0').props.style);
  const body = StyleSheet.flatten(host('markdown-cell-1-0').props.style);
  expect(header.width).toBe(body.width);
  expect(Number(header.width)).toBeGreaterThan(200);
});
it('wide tables keep their measured columns and small tables fill the available width', () => {
  expect(
    tableColumnWidths(
      [
        [90, 80],
        [220, 100],
      ],
      300,
    ),
  ).toEqual([220, 100]);
  expect(tableColumnWidths([[50, 50]], 300)).toEqual([150, 150]);
});
it('streaming prefixes remain parseable and preserve a following completed block', () => {
  const source = '**正在输出**\n\n```ts\nconst a = 1;\n```\n\n- 结束';
  for (let i = 0; i <= source.length; i++)
    expect(() => parseMarkdown(source.slice(0, i))).not.toThrow();
  expect(parseMarkdown(source).map(block => block.type)).toEqual([
    'paragraph',
    'code',
    'list',
  ]);
});
it('task markers are non-interactive and code blocks retain horizontal scrolling', async () => {
  await render('- [x] 完成\n\n```ts\nconst x = 1;\n```');
  const checked = tree.root.find(
    n => typeof n.type === 'string' && n.props.accessibilityRole === 'checkbox',
  );
  expect(checked.props.accessibilityState).toEqual({
    checked: true,
    disabled: true,
  });
  expect(checked.props.onPress).toBeUndefined();
  expect(host('markdown-code-scroll').props.horizontal).toBe(true);
});

it('resolves links with the actual RN URL shim used by Hermes, including origin-relative paths', () => {
  const original = global.URL;
  // eslint-disable-next-line @react-native/no-deep-imports -- verify the real RN URL shim rather than Node's implementation
  const NativeURL = require('react-native/Libraries/Blob/URL').URL;
  try {
    global.URL = NativeURL;
    expect(markdownUrl('/image.png', 'https://work.test/team')).toBe(
      'https://work.test/image.png',
    );
    expect(markdownUrl('image.png', 'https://work.test/team')).toBe(
      'https://work.test/team/image.png',
    );
    expect(markdownUrl('HTTPS://work.test/path')?.toLowerCase()).toBe(
      'https://work.test/path',
    );
    expect(markdownUrl('file:///tmp/a')).toBeNull();
  } finally {
    global.URL = original;
  }
});

it('keeps columns aligned before measurement and when viewport layout arrives after cell callbacks', async () => {
  await render(
    '| 方案 | 否决原因 |\n| --- | --- |\n| `HISTSIZE=0` / `unset HISTFILE` 全局关历史 | 影响所有命令的历史记录 |',
  );
  const width = (row: number, column: number) =>
    Number(
      StyleSheet.flatten(host(`markdown-cell-${row}-${column}`).props.style)
        .width,
    );
  const aligned = () => {
    for (let column = 0; column < 2; column++) {
      expect(Number.isFinite(width(0, column))).toBe(true);
      expect(width(0, column)).toBeGreaterThan(0);
      expect(width(1, column)).toBe(width(0, column));
    }
  };
  aligned();
  const staleLayout = host('markdown-measure-cell-0-0').props.onLayout;
  const measure = (row: number, column: number, cellWidth: number) =>
    host(`markdown-measure-cell-${row}-${column}`).props.onLayout({
      nativeEvent: { layout: { width: cellWidth } },
    });
  // This ordering caused the old cache to be cleared without fresh cell callbacks.
  await act(async () => {
    measure(0, 0, 60);
    measure(0, 1, 70);
    measure(1, 0, 200);
    measure(1, 1, 70);
  });
  aligned();
  expect(
    tree.root.findAllByProps({ testID: 'markdown-table-measurements' }),
  ).toHaveLength(0);
  await act(async () =>
    host('markdown-table-scroll').props.onLayout({
      nativeEvent: { layout: { width: 300 } },
    }),
  );
  aligned();
  expect(
    tree.root.findAllByProps({ testID: 'markdown-table-measurements' }).length,
  ).toBeGreaterThan(0);
  await act(async () => {
    staleLayout({ nativeEvent: { layout: { width: 999 } } });
    measure(0, 0, 60);
    measure(0, 1, 70);
    measure(1, 0, 200);
  });
  aligned();
  // The missing fourth measurement must not leave different rows in auto layout.
  expect(width(0, 0)).toBe(150);
  await act(async () => measure(1, 1, 70));
  aligned();
  expect(width(0, 0)).toBeGreaterThan(200);
  expect(width(0, 0)).toBeLessThan(999);
  expect(
    tree.root.findAllByProps({ testID: 'markdown-table-measurements' }),
  ).toHaveLength(0);
});

it('reuses intrinsic widths when a viewport resize only stretches the grid', async () => {
  await render('| A | B |\n| --- | --- |\n| 长内容 | 短内容 |');
  await act(async () =>
    host('markdown-table-scroll').props.onLayout({
      nativeEvent: { layout: { width: 1000 } },
    }),
  );
  await act(async () => {
    for (const [row, column, width] of [
      [0, 0, 60],
      [0, 1, 70],
      [1, 0, 200],
      [1, 1, 100],
    ])
      host(`markdown-measure-cell-${row}-${column}`).props.onLayout({
        nativeEvent: { layout: { width } },
      });
  });
  expect(
    tree.root.findAllByProps({ testID: 'markdown-table-measurements' }),
  ).toHaveLength(0);
  await act(async () =>
    host('markdown-table-scroll').props.onLayout({
      nativeEvent: { layout: { width: 1100 } },
    }),
  );
  expect(
    tree.root.findAllByProps({ testID: 'markdown-table-measurements' }),
  ).toHaveLength(0);
  expect(
    StyleSheet.flatten(host('markdown-table').props.style).width,
  ).toBeCloseTo(1100);
  expect(StyleSheet.flatten(host('markdown-cell-0-0').props.style).width).toBe(
    StyleSheet.flatten(host('markdown-cell-1-0').props.style).width,
  );
});
