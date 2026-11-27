import {
  createStreamingMarkdownParser,
  parseMarkdown,
} from '../src/components/markdown/parse';

const header = '| 名称 | 值 |\n| --- | --- |\n';

it('commits table rows only at EOL, flushes the last unfinished row at EOF and keeps prose live', () => {
  const parse = createStreamingMarkdownParser();
  const initial = parse(header, true);
  expect(parse(header + '| 苹果 | 1', true)).toBe(initial);
  expect(parse(header + '| 苹果 | 12 |', true)).toBe(initial);
  const line = header + '| 苹果 | 12 |\n';
  const committed = parse(line, true);
  expect(committed).toEqual(parseMarkdown(line));
  expect(parse(line + '| 梨 | 3', true)).toBe(committed);
  expect(parse(line + '| 梨 | 3', false)).toEqual(
    parseMarkdown(line + '| 梨 | 3'),
  );
  const prose = line + '\n后续正文';
  const withProse = parse(prose, true);
  const grown = parse(prose + '继续增长', true);
  expect(grown[0]).toBe(withProse[0]);
  expect(grown).toEqual(parseMarkdown(prose + '继续增长'));
});

it.each(['\n', '\r\n', '\r'])(
  'supports line endings %j and chunks with several completed rows',
  eol => {
    const parse = createStreamingMarkdownParser();
    const text = (header + '| a | 1 |\n| b | 2 |\n').replace(/\n/g, eol);
    const committed = parse(text + '| c', true);
    expect(committed).toEqual(parseMarkdown(text));
    expect(parse(text + '| c | 3', true)).toBe(committed);
    expect(parse(text + '| c | 3', false)).toEqual(
      parseMarkdown(text + '| c | 3'),
    );
  },
);

it('handles table edits, nested tables, code fences and incomplete separators using Markdown syntax', () => {
  const parse = createStreamingMarkdownParser();
  const nested = header
    .split('\n')
    .filter(Boolean)
    .map(line => '> ' + line + '\n')
    .join('');
  const first = parse(nested, true);
  expect(parse(nested + '> | a', true)).toBe(first);
  expect(parse(nested + '> | a | 1 |\n', true)).toEqual(
    parseMarkdown(nested + '> | a | 1 |\n'),
  );
  const code = '```txt\n' + header + '| a';
  expect(parse(code, true)).toEqual(parseMarkdown(code));
  const changed = header + '| edited | 2 |\n';
  expect(parse(changed, true)).toEqual(parseMarkdown(changed));
  expect(parse('| a | b |\n| --', false)).toEqual(
    parseMarkdown('| a | b |\n| --'),
  );
});
