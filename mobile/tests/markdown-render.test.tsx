/**
 * [INPUT]: 依赖 Markdown / CodeBlock / ToolCallCard / UserMessage / AssistantMessage 组件。
 * [OUTPUT]: 覆盖代码块语言名与复制按钮、表格行数、列表与粗体渲染、工具卡片折叠展开。
 * [POS]: 渲染层的回归；解析逻辑另见 markdown-parse.test.ts。
 * [PROTOCOL]: 组件规格见 docs/IMPLEMENTATION-PLAN.md 13.3 ChatScreen。
 */

import React from 'react';
import { SettingsScope } from '../src/ui/settings/controls';
import { Clipboard, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { Path } from 'react-native-svg';

import AssistantMessage from '../src/components/AssistantMessage';
import { CodeBlock, Markdown } from '../src/components/markdown/Render';
import ToolCallCard from '../src/components/ToolCallCard';
import UserMessage, {
  USER_BUBBLE_BACKDROP_ALPHA,
} from '../src/components/UserMessage';
import type { ChatMessage, ToolCallDetail } from '../src/types';
import { Icon } from '../src/ui/Icon';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { makeTheme } from '../src/ui/theme';
import { resetUIForTests, setChatBackground } from '../src/store/ui';

function flatten(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (typeof value === 'number') {
    out.push(String(value));
    return;
  }
  if (value && typeof value === 'object' && 'children' in value) {
    flatten((value as { children: unknown }).children, out);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
  }
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  for (const node of tree.root.findAllByType('Text' as never)) {
    flatten(node.children, out);
  }
  return out;
}

/**
 * 整棵渲染树的文本拼成一串。
 *
 * 代码块着色后一行会被拆成多个 <Text> 片段（关键字、空格、参数各一个），
 * 逐节点断言拿到的是碎片，所以这类断言改用整串包含。
 */
function contentText(tree: ReactTestRenderer.ReactTestRenderer): string {
  const walk = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(walk).join('');
    if (value && typeof value === 'object' && 'children' in value) {
      return walk((value as { children?: unknown }).children);
    }
    return '';
  };
  return walk(tree.toJSON());
}

/** 复合组件与其宿主节点都会命中 testID，这里只取宿主节点（保留首个）。 */
function found(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID).slice(0, 1);
}

/**
 * 着色片段的颜色。
 *
 * 着色片段只带一个 color 样式（字号、字体都继承外层 Text），
 * 据此可以和语言名、复制按钮这类普通 Text 区分开。
 */
function spanColors(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(node => {
      const style = node.props.style;
      return (
        style !== null &&
        style !== undefined &&
        !Array.isArray(style) &&
        typeof style === 'object' &&
        Object.keys(style).length === 1 &&
        typeof (style as { color?: unknown }).color === 'string'
      );
    })
    .map(node => node.props.style.color as string);
}

let tree: ReactTestRenderer.ReactTestRenderer | null = null;
/** RN 0.84 的 Clipboard 已标废弃，访问时会打一条 warn；本仓不能加依赖，测试里静音。 */
let warnSpy: jest.SpyInstance;

beforeEach(() => {
  resetUIForTests();
  warnSpy = jest
    .spyOn(console, 'warn')
    .mockImplementation((...args: unknown[]) => {
      const first = args[0];
      if (
        typeof first === 'string' &&
        first.startsWith('Clipboard has been extracted')
      )
        return;
      // 其余警告照常输出，不吞掉真正的问题
      process.stdout.write(`console.warn ${String(first)}\n`);
    });
});

afterEach(() => {
  warnSpy.mockRestore();
  if (tree) {
    ReactTestRenderer.act(() => tree?.unmount());
    tree = null;
  }
  jest.restoreAllMocks();
});

function render(
  element: React.ReactElement,
): ReactTestRenderer.ReactTestRenderer {
  let rendered: ReactTestRenderer.ReactTestRenderer | null = null;
  ReactTestRenderer.act(() => {
    rendered = ReactTestRenderer.create(
      element.type === AssistantMessage ? (
        <SettingsScope>{element}</SettingsScope>
      ) : (
        element
      ),
    );
  });
  tree = rendered!;
  return rendered!;
}

describe('公式渲染', () => {
  it.each([String.raw`### 4. 为什么场方程右边是 $8\pi G/c^4$`, String.raw`**4. 为什么场方程右边是 $8\pi G/c^4$**`])('小标题公式排成图形：%s', source => {
    const rendered = render(<Markdown text={source} />);
    expect(contentText(rendered)).toContain('为什么场方程右边是');
    expect(contentText(rendered)).not.toContain('$8');
    expect(rendered.root.findAllByType(Path).length).toBeGreaterThan(0);
  });
  it('行内公式排成 SVG，不再显示 $ 源码', () => {
    const rendered = render(<Markdown text={'设 $x^2$ 为变量'} />);
    expect(found(rendered, 'markdown-math')).toHaveLength(1);
    expect(found(rendered, 'markdown-math-source')).toHaveLength(0);
    expect(contentText(rendered)).not.toContain('$x^2$');
    // 真的解析成了图形：SvgXml 解析失败时会静默返回空视图
    expect(rendered.root.findAllByType(Path).length).toBeGreaterThan(0);
  });

  it('块级公式独占一行', () => {
    const rendered = render(<Markdown text={'$$\n\\int_0^1 x dx\n$$'} />);
    expect(found(rendered, 'markdown-math')).toHaveLength(1);
    expect(contentText(rendered)).not.toContain('\\int_0^1');
  });

  it('写错的公式回退成源码，不显示 MathJax 的错误块', () => {
    const rendered = render(<Markdown text={'$\frac{$'} />);
    expect(found(rendered, 'markdown-math-source')).toHaveLength(1);
    expect(contentText(rendered)).toContain('$\frac{$');
  });
});

describe('Markdown 渲染', () => {
  it('段落、粗体、行内代码都能画出来', () => {
    const rendered = render(<Markdown text={'前 **粗** 后 `code`'} />);
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['前 ', '粗', ' 后 ', 'code']));
  });

  it('代码块显示语言名与复制按钮', () => {
    const rendered = render(<Markdown text={'```bash\nfdisk -l\n```'} />);
    expect(found(rendered, 'markdown-code-block')).toHaveLength(1);
    expect(found(rendered, 'markdown-code-copy')).toHaveLength(1);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['bash', '复制']));
    expect(contentText(rendered)).toContain('fdisk -l');
  });

  it('有语法定义的语言按下发 token 着色', () => {
    const rendered = render(<Markdown text={'```ts\nconst a = 1;\n```'} />);
    // 着色片段只带一个 color 样式，据此和普通 Text 区分开
    const colors = spanColors(rendered);
    expect(colors.length).toBeGreaterThan(1);
    expect(new Set(colors).size).toBeGreaterThan(1);
    expect(contentText(rendered)).toContain('const a = 1;');
  });

  it('认不出的语言退回纯文本，不猜颜色', () => {
    const rendered = render(<Markdown text={'```unknownlang\nfoo bar\n```'} />);
    expect(contentText(rendered)).toContain('foo bar');
    expect(spanColors(rendered)).toHaveLength(0);
  });

  it('点复制会把代码写进剪贴板', () => {
    const spy = jest
      .spyOn(Clipboard, 'setString')
      .mockImplementation(() => undefined);
    const rendered = render(<CodeBlock lang="js" code="const a = 1;" />);
    const button = found(rendered, 'markdown-code-copy')[0];

    ReactTestRenderer.act(() => {
      button.props.onPress();
    });

    expect(spy).toHaveBeenCalledWith('const a = 1;');
    expect(texts(rendered)).toEqual(expect.arrayContaining(['已复制']));
  });

  it('无语言名的代码块标 text', () => {
    const rendered = render(<Markdown text={'```\nplain\n```'} />);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['text']));
  });

  it('列表渲染序号与圆点', () => {
    const rendered = render(<Markdown text={'1. 一\n2. 二'} />);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['1.', '2.', '一', '二']),
    );
  });

  it('列表正文在 row 里自己收缩，不会顶出气泡右边界', () => {
    const rendered = render(<Markdown text={'1. 一\n2. 二'} />);
    const items = rendered.root.findAll(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.flexDirection === 'row',
    );
    /*
      row 里的 Text 默认 flexShrink 是 0，会按最长一行排版并溢出容器；
      必须显式 flex，才能让长列表项在气泡宽度内换行。
    */
    const listItem = items.find(
      node =>
        node.findAll(
          child =>
            typeof child.type === 'string' &&
            StyleSheet.flatten(child.props.style)?.flex === 1,
        ).length > 0,
    );
    expect(listItem).toBeDefined();
    const body = listItem!.findAll(
      child =>
        typeof child.type === 'string' &&
        StyleSheet.flatten(child.props.style)?.flex === 1,
    )[0];
    expect(StyleSheet.flatten(body.props.style).flex).toBe(1);
  });

  it('宽表格横向滚动，单元格保持列宽而不是被挤成窄列', () => {
    const rendered = render(
      <Markdown text={'| a | b |\n| --- | --- |\n| 1 | 2 |'} />,
    );
    const scroll = found(rendered, 'markdown-table-scroll')[0];
    expect(scroll.props.horizontal).toBe(true);
    expect(scroll.props.nestedScrollEnabled).toBe(true);
    expect(scroll.props.bounces).toBe(false);
    expect(scroll.props.alwaysBounceHorizontal).toBe(false);
    expect(scroll.props.alwaysBounceVertical).toBe(false);
    expect(scroll.props.overScrollMode).toBe('never');
    const cell = found(rendered, 'markdown-cell-0-0')[0];
    expect(StyleSheet.flatten(cell.props.style).flexShrink).toBe(0);
  });

  it('表格渲染成一层行，无外框', () => {
    const rendered = render(
      <Markdown text={'| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'} />,
    );
    expect(found(rendered, 'markdown-table')).toHaveLength(1);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['a', 'b', '1', '2', '3', '4']),
    );
  });

  it('表格面与表头 / 斑马纹都是半透明，能透出对话背景（T33）', () => {
    const rendered = render(
      <Markdown text={'| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'} />,
    );
    const alphaOf = (value: string | undefined): number => {
      const match = /^rgba\([^)]*?([\d.]+)\)$/.exec(String(value));
      return match ? Number(match[1]) : 1;
    };
    const tableStyle = StyleSheet.flatten(
      found(rendered, 'markdown-table')[0].props.style,
    );
    // 表格底是半透明面，不是纯色卡片
    expect(alphaOf(tableStyle.backgroundColor)).toBeLessThan(0.95);
    expect(alphaOf(tableStyle.backgroundColor)).toBeGreaterThan(0);
    // 表头与斑马纹只在表格底上再叠一层更淡的半透明色，行分界不靠实心底
    const rowStyles = rendered.root.findAll(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
        StyleSheet.flatten(node.props.style)?.backgroundColor !== undefined,
    );
    expect(rowStyles.length).toBeGreaterThan(1);
    for (const row of rowStyles) {
      const alpha = alphaOf(
        StyleSheet.flatten(row.props.style).backgroundColor,
      );
      expect(alpha).toBeGreaterThan(0);
      expect(alpha).toBeLessThan(0.5);
    }
  });

  it('空文本不渲染任何东西', () => {
    const rendered = render(<Markdown text="" />);
    expect(rendered.toJSON()).toBeNull();
  });

  it('斜体与链接渲染为格式化文字', () => {
    const rendered = render(<Markdown text={'*斜体* 和 [链接](http://a)'} />);
    expect(contentText(rendered)).toContain('斜体 和 链接');
  });
});

describe('用户消息', () => {
  const message: ChatMessage = {
    id: 'u1',
    role: 'user',
    at: 1,
    parts: [{ type: 'text', text: '帮我改个 bug' }],
  };

  it('右侧灰底气泡', () => {
    const rendered = render(<UserMessage message={message} />);
    expect(found(rendered, 'user-message-u1')).toHaveLength(1);
    // 气泡正文 + 右下角的时间行（T8 给用户消息补了时间）
    expect(texts(rendered)[0]).toBe('帮我改个 bug');
    expect(texts(rendered)).toHaveLength(2);
    const row = rendered.root.find(
      node =>
        node.props.testID === 'user-message-u1' &&
        node.props.style !== undefined,
    );
    const style = Array.isArray(row.props.style)
      ? Object.assign({}, ...row.props.style)
      : row.props.style;
    expect(style.justifyContent).toBe('flex-end');
  });

  it('没有自定义背景时气泡底色也固定为主题主色的 70% 透明', () => {
    const rendered = render(<UserMessage message={message} />);
    const bubble = rendered.root.find(
      node =>
        node.props.testID === 'user-message-bubble' &&
        typeof node.type === 'string',
    );
    const style = StyleSheet.flatten(bubble.props.style);
    const alpha = /^rgba\([^)]*?([\d.]+)\)$/.exec(
      String(style.backgroundColor),
    );
    expect(alpha).not.toBeNull();
    expect(Number(alpha![1])).toBeCloseTo(USER_BUBBLE_BACKDROP_ALPHA, 2);
    expect(style.opacity).toBeUndefined();
  });

  it('设置自定义背景后只有气泡底色降到 70%，文字仍然实心', () => {
    setChatBackground('file:///bg.jpg');
    try {
      const rendered = render(<UserMessage message={message} />);
      const bubble = rendered.root.find(
        node =>
          node.props.testID === 'user-message-bubble' &&
          typeof node.type === 'string',
      );
      const style = StyleSheet.flatten(bubble.props.style);
      // 底色半透明，让底图透出来
      const alpha = /^rgba\([^)]*?([\d.]+)\)$/.exec(
        String(style.backgroundColor),
      );
      expect(alpha).not.toBeNull();
      expect(Number(alpha![1])).toBeCloseTo(USER_BUBBLE_BACKDROP_ALPHA, 2);
      /*
        关键区别：整块不透明（不能用 opacity 降），
        否则文字和附件会跟着背景图一起变淡。
      */
      expect(style.opacity).toBeUndefined();
      const body = rendered.root.find(
        node =>
          typeof node.type === 'string' &&
          typeof node.props.children === 'string' &&
          node.props.children === '帮我改个 bug',
      );
      expect(StyleSheet.flatten(body.props.style).opacity).toBeUndefined();
    } finally {
      setChatBackground(null);
    }
  });

  it('多个 text part 用换行拼接', () => {
    const rendered = render(
      <UserMessage
        message={{
          ...message,
          parts: [
            { type: 'text', text: '一' },
            { type: 'text', text: '二' },
          ],
        }}
      />,
    );
    expect(texts(rendered)[0]).toBe('一\n二');
  });
});

describe('助手消息', () => {
  const toolCalls: Record<string, ToolCallDetail> = {
    'call-1': {
      id: 'call-1',
      name: 'bash',
      title: 'Bash',
      kind: 'execute',
      status: 'completed',
      input: { command: 'ls' },
      output: 'a.txt',
    },
  };

  const message: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    at: 2,
    parts: [
      { type: 'text', text: '看看 `df -hT`' },
      { type: 'thought', text: '先看磁盘' },
      { type: 'tool_call', toolCallId: 'call-1' },
      { type: 'file', name: 'a.png', uri: 'file:///a.png' },
      { type: 'compaction', kind: 'auto', tokensSaved: 100 },
      { type: 'error', reason: '连接超时' },
    ],
  };

  it('按 part 分派渲染', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={toolCalls} />,
    );
    expect(found(rendered, 'assistant-message-a1')).toHaveLength(1);
    // Intermediate prose and tool cards belong to the same expandable process.
    const trigger = rendered.root.find(
      node =>
        node.props.testID === 'process-toggle' &&
        typeof node.props.onPress === 'function',
    );
    ReactTestRenderer.act(() => trigger.props.onPress());
    const all = texts(rendered);
    expect(all).toEqual(
      expect.arrayContaining([
        '看看 ',
        'df -hT',
        '执行了 1 次操作',
        '连接超时',
      ]),
    );
    /*
      file part 现在由 AttachmentView 渲染：图片走 <Image>（文本层看不到名字），
      非图片走一行文件名。这一条是 .png，所以按 image 断言。
      远端那种只带 fileRef 的换链接行为见 tests/attachment-view.test.tsx。
    */
    expect(found(rendered, 'attachment-image-a.png')).toHaveLength(1);
  });

  it('展开聚合行后只显示工具行，隐藏思考原文', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={toolCalls} />,
    );
    const pressable = rendered.root.findAll(
      node =>
        typeof node.props.onPress === 'function' &&
        node.props.accessibilityState?.expanded === false,
    )[0];
    ReactTestRenderer.act(() => pressable.props.onPress());
    expect(texts(rendered)).toEqual(expect.arrayContaining(['执行了命令：ls']));
    expect(texts(rendered)).not.toContain('先看磁盘');
  });

  it('展开和收起时都不显示思考原文', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={toolCalls} />,
    );
    expect(texts(rendered)).not.toEqual(expect.arrayContaining(['先看磁盘']));

    // 折叠行本身是 Pressable，testID 在包一层的 View 上
    const pressable = rendered.root.findAll(
      node =>
        typeof node.props.onPress === 'function' &&
        node.props.accessibilityState?.expanded === false,
    )[0];
    ReactTestRenderer.act(() => pressable.props.onPress());
    expect(texts(rendered)).not.toContain('先看磁盘');
  });

  it('工具详情缺失时保留操作数，展开后给一行占位', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    expect(texts(rendered)).toContain('执行过程');
    const trigger = rendered.root.find(
      node =>
        node.props.testID === 'process-toggle' &&
        typeof node.props.onPress === 'function',
    );
    ReactTestRenderer.act(() => trigger.props.onPress());
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['工具调用 call-1']),
    );
  });

  it.each<ChatMessage['parts']>([
    [{ type: 'tool_call', toolCallId: 'call-1' }],
    [{ type: 'file', name: 'result.txt', uri: 'file:///result.txt' }],
    [{ type: 'error', reason: 'engine_cancelled' }],
    [{ type: 'text', text: ' \n ' }, { type: 'tool_call', toolCallId: 'call-1' }],
  ])('没有可复制正文时不显示复制按钮（%j）', (...parts) => {
    const rendered = render(
      <AssistantMessage message={{ ...message, parts }} toolCalls={toolCalls} turnRunning={false} />,
    );
    expect(found(rendered, 'assistant-copy')).toHaveLength(0);
  });

  it('流式消息正文不单独渲染思考状态，由 ChatScreen 为当前轮次统一显示', () => {
    const rendered = render(
      <AssistantMessage
        message={{
          ...message,
          parts: [{ type: 'text', text: '输出中' }],
          streaming: true,
        }}
        toolCalls={{}}
      />,
    );
    expect(texts(rendered)).toContain('输出中');
    expect(texts(rendered)).not.toContain('正在思考...');
  });
});

describe('工具卡片', () => {
  const detail: ToolCallDetail = {
    id: 'call-1',
    name: 'bash',
    title: 'Bash',
    kind: 'execute',
    status: 'completed',
    input: { command: 'ls' },
    output: 'a.txt',
  };

  it('没有新增信息时只显示一行，不提供展开', () => {
    const rendered = render(<ToolCallCard detail={detail} />);
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['执行了命令：ls']));
    expect(all).not.toEqual(expect.arrayContaining(['参数']));
    expect(
      found(rendered, 'tool-call-call-1')[0].props.onPress,
    ).toBeUndefined();
  });

  it('点开也只展示操作说明', () => {
    const rendered = render(
      <ToolCallCard detail={{ ...detail, summary: '查看工作区文件' }} />,
    );
    const card = found(rendered, 'tool-call-call-1')[0];
    ReactTestRenderer.act(() => card.props.onPress());

    const all = texts(rendered);
    expect(all).toContain('执行了命令：ls');
    expect(all.join('')).not.toMatch(/参数|输出|a.txt|command/);
  });

  it('失败时摘要与类别图标用语义红色，不再重复显示叉标记', () => {
    const rendered = render(
      <ThemeProvider mode="light" motionReduced>
        <ToolCallCard
          detail={{ ...detail, summary: '查看工作区文件', status: 'failed' }}
        />
      </ThemeProvider>,
    );
    expect(texts(rendered)).toEqual(expect.arrayContaining(['失败']));
    const icons = rendered.root.findAllByType(Icon);
    expect(icons.map(node => node.props.name)).toEqual(['square-terminal']);
    const danger = makeTheme('light').color.danger;
    expect(icons[0].props.color).toBe(danger);
    const summary = rendered.root
      .findAllByType('Text' as never)
      .find(node => node.props.children === '查看工作区文件')!;
    expect(StyleSheet.flatten(summary.props.style).color).toBe(danger);
  });
});
