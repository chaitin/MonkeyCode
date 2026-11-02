/**
 * [INPUT]: 依赖 src/lib/highlight 的纯函数（不渲染组件、不碰 React Native）。
 * [OUTPUT]: 覆盖语言识别、token 分档、按行切分、文本往返与降级规则。
 * [POS]: 代码高亮的回归；对话代码块与工作区预览共用这套结果。
 * [PROTOCOL]: 选型与颜色档位见 highlight.ts 头部；未识别语言必须返回 null。
 */

import {
  highlight,
  isHighlighted,
  languageOfPath,
  normalizeLanguage,
  textOf,
} from '../src/lib/highlight';
import type { CodeLine, TokenKind } from '../src/lib/highlight';

/** 某一段文字被归到了哪一档。 */
function kindOf(lines: CodeLine[] | null, text: string): TokenKind | undefined {
  for (const line of lines ?? []) {
    for (const token of line.tokens) {
      if (token.text.includes(text)) return token.kind;
    }
  }
  return undefined;
}

describe('语言识别', () => {
  it('常见语言都有语法定义', () => {
    const langs = [
      'typescript',
      'javascript',
      'tsx',
      'jsx',
      'json',
      'go',
      'python',
      'rust',
      'java',
      'c',
      'cpp',
      'csharp',
      'bash',
      'sql',
      'yaml',
      'ini',
      'markdown',
      'diff',
      'css',
      'kotlin',
      'swift',
      'html',
    ];
    for (const lang of langs) {
      expect([lang, isHighlighted(lang)]).toEqual([lang, true]);
    }
  });

  it('别名归一', () => {
    expect(normalizeLanguage('TS')).toBe('typescript');
    expect(normalizeLanguage('language-js')).toBe('javascript');
    expect(normalizeLanguage('sh')).toBe('bash');
    expect(normalizeLanguage('yml')).toBe('yaml');
    expect(normalizeLanguage('toml')).toBe('ini');
    expect(normalizeLanguage('cs')).toBe('csharp');
    expect(normalizeLanguage('')).toBeNull();
    expect(normalizeLanguage(undefined)).toBeNull();
  });

  it('按扩展名推断，认不出返回 null', () => {
    expect(languageOfPath('/a/b/App.tsx')).toBe('tsx');
    expect(languageOfPath('src/main.go')).toBe('go');
    expect(languageOfPath('Dockerfile')).toBe('bash');
    expect(languageOfPath('config.toml')).toBe('ini');
    expect(languageOfPath('Program.cs')).toBe('csharp');
    expect(languageOfPath('LICENSE')).toBeNull();
  });
});

describe('分档', () => {
  it('关键字、字符串、数字、注释各归各档', () => {
    const code = ['// 注释', 'const name = "monkey";', 'if (count > 3) return;'].join('\n');
    const lines = highlight(code, 'ts');
    expect(kindOf(lines, '// 注释')).toBe('comment');
    expect(kindOf(lines, '"monkey"')).toBe('string');
    expect(kindOf(lines, 'const')).toBe('keyword');
    expect(kindOf(lines, '3')).toBe('number');
  });

  it('类型名与函数名分开着色', () => {
    const lines = highlight('function readUser(id: number): User {}', 'ts');
    expect(kindOf(lines, 'readUser')).toBe('function');
  });

  it('HTML 标签与属性各占一档', () => {
    const lines = highlight('<div class="box">hi</div>', 'html');
    expect(kindOf(lines, 'div')).toBe('tag');
    expect(kindOf(lines, 'class')).toBe('attr');
  });
});

describe('按行切分', () => {
  it('行号从 1 开始且连续', () => {
    const lines = highlight('a\nb\nc', 'js') ?? [];
    expect(lines.map(line => line.no)).toEqual([1, 2, 3]);
  });

  it('空行保留为没有 token 的行', () => {
    const lines = highlight('a\n\nb', 'js') ?? [];
    expect(lines).toHaveLength(3);
    expect(lines[1].tokens).toHaveLength(0);
  });

  it('CRLF 归一后不影响行数', () => {
    const lines = highlight('a\r\nb', 'js') ?? [];
    expect(lines).toHaveLength(2);
  });
});

describe('降级', () => {
  it('认不出的语言返回 null，由调用方按纯文本渲染', () => {
    expect(highlight('foo', 'unknown-lang')).toBeNull();
    expect(highlight('foo', '')).toBeNull();
    expect(highlight('foo', null)).toBeNull();
  });

  it('超长内容不 tokenize，避免卡住 JS 线程', () => {
    expect(highlight('a'.repeat(50001), 'js')).toBeNull();
  });
});

describe('文本往返', () => {
  it('高亮结果的纯文本与输入一致', () => {
    const code = ['const a = 1;', '', '  // 缩进与空行', 'export default a;'].join('\n');
    expect(textOf(highlight(code, 'ts'))).toBe(code);
  });
});
