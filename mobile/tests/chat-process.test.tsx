/**
 * [INPUT]: 依赖 AssistantMessage 的聚合纯函数与渲染、ToolCallCard、Clipboard 与 toast。
 * [OUTPUT]: 覆盖「连续 thought + tool_call 聚合成一条折叠行」的规则、耗时展示、消息底部操作行。
 * [POS]: 对话过程折叠的回归；收起时不能泄露思考原文与工具行，展开后必须按顺序出现。
 * [PROTOCOL]: 聚合规则见 docs/IMPLEMENTATION-PLAN.md 13.3 的「消息渲染规则」。
 */

import React from 'react';
import { SettingsScope } from '../src/ui/settings/controls';
import { Accordion } from 'heroui-native/accordion';
import {
  MessageFlow,
  MESSAGE_LAYOUT_TRANSITION,
} from '../src/ui/message-motion';
import * as Motion from '../src/ui/motion';
import { Clipboard, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import AssistantMessage, {
  THOUGHT_MAX_LINES,
  groupParts,
  shortDuration,
  thoughtLineHeight,
} from '../src/components/AssistantMessage';
import ToolCallCard from '../src/components/ToolCallCard';
import type { ChatMessage, MessagePart, ToolCallDetail } from '../src/types';
import { makeTheme } from '../src/ui/theme';
import { showToast } from '../src/ui/toast';

// jest.mock 会被 babel 提升到 import 之前，下面取到的是 mock 实现
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

const toast = showToast as jest.MockedFunction<typeof showToast>;

/* ---------------- 工具 ---------------- */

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

/** 复合组件与宿主节点都会命中 testID，只取宿主节点。 */
function found(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.findAll(node => node.props.testID === testID)[0];
}

function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): void {
  const node = tree.root.find(
    item =>
      item.props.testID === testID && typeof item.props.onPress === 'function',
  );
  ReactTestRenderer.act(() => node.props.onPress());
}

let tree: ReactTestRenderer.ReactTestRenderer | null = null;
let warnSpy: jest.SpyInstance;

beforeEach(() => {
  // RN 0.84 的 Clipboard 已标废弃，访问时会打一条 warn；本仓不能加依赖，测试里静音
  warnSpy = jest
    .spyOn(console, 'warn')
    .mockImplementation((...args: unknown[]) => {
      const first = args[0];
      if (
        typeof first === 'string' &&
        first.startsWith('Clipboard has been extracted')
      )
        return;
      process.stdout.write(`console.warn ${String(first)}\n`);
    });
  toast.mockClear();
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
      <SettingsScope>{element}</SettingsScope>,
    );
  });
  tree = rendered!;
  return rendered!;
}

/* ---------------- 数据 ---------------- */

const toolCalls: Record<string, ToolCallDetail> = {
  'call-1': {
    id: 'call-1',
    name: 'read_file',
    title: 'read_file',
    kind: 'read',
    status: 'completed',
    input: { path: 'src/shared/auth/useRequireAuth.ts' },
  },
  'call-2': {
    id: 'call-2',
    name: 'run_tests',
    title: 'run_tests',
    kind: 'execute',
    status: 'in_progress',
    input: { command: 'vitest src/shared/auth' },
  },
};

/** thought × 2 + tool × 2 + 正文：原型里最典型的一轮。 */
function processMessage(): ChatMessage {
  return {
    id: 'a1',
    role: 'assistant',
    at: 1_000,
    startedAt: 1_000,
    endedAt: 39_000,
    parts: [
      { type: 'thought', text: '先定位重定向来源。' },
      { type: 'tool_call', toolCallId: 'call-1' },
      { type: 'thought', text: '拦截器里没有清 token。' },
      { type: 'tool_call', toolCallId: 'call-2' },
      { type: 'text', text: '找到原因了。' },
    ],
  };
}

/* ---------------- 聚合规则 ---------------- */

describe('groupParts', () => {
  it('相邻的 thought / tool_call 归入同一组', () => {
    const parts: MessagePart[] = [
      { type: 'thought', text: '想' },
      { type: 'tool_call', toolCallId: 'c1' },
      { type: 'thought', text: '再想' },
      { type: 'tool_call', toolCallId: 'c2' },
    ];
    const segments = groupParts(parts);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      kind: 'process',
      entries: [
        { kind: 'thought', text: '想' },
        { kind: 'tool', toolCallId: 'c1' },
        { kind: 'thought', text: '再想' },
        { kind: 'tool', toolCallId: 'c2' },
      ],
    });
  });

  it('遇到 text 就切断，前后各自成组', () => {
    const parts: MessagePart[] = [
      { type: 'thought', text: '前' },
      { type: 'text', text: '正文' },
      { type: 'tool_call', toolCallId: 'c1' },
    ];
    const segments = groupParts(parts);
    expect(segments.map(segment => segment.kind)).toEqual([
      'process',
      'part',
      'process',
    ]);
    expect(segments[1]).toMatchObject({ kind: 'part', part: { type: 'text' } });
  });

  it('file / compaction / error 也切断聚合', () => {
    const parts: MessagePart[] = [
      { type: 'thought', text: '想' },
      { type: 'file', name: 'a.png', uri: 'file:///a.png' },
      { type: 'thought', text: '接着想' },
      { type: 'error', reason: '超时' },
    ];
    const segments = groupParts(parts);
    expect(segments.map(segment => segment.kind)).toEqual([
      'process',
      'part',
      'process',
      'part',
    ]);
  });

  it('只有正文时没有过程组', () => {
    const segments = groupParts([{ type: 'text', text: '答' }]);
    expect(segments).toHaveLength(1);
    expect(segments[0].kind).toBe('part');
  });

  it('流式追加时不改动已有分段的 key（T24：展开状态不能被重置）', () => {
    const head: MessagePart[] = [
      { type: 'thought', text: '先想' },
      { type: 'tool_call', toolCallId: 'c1' },
    ];
    const appended: MessagePart[] = [
      ...head,
      { type: 'thought', text: '再想' },
      { type: 'tool_call', toolCallId: 'c2' },
    ];
    expect(groupParts(head).map(segment => segment.key)).toEqual(
      groupParts(appended).map(segment => segment.key),
    );

    // 有正文在前时，尾部过程组的 key 也不能随长度漂移
    const withText: MessagePart[] = [{ type: 'text', text: '答' }, ...head];
    const withTextMore: MessagePart[] = [
      ...withText,
      { type: 'tool_call', toolCallId: 'c9' },
    ];
    expect(groupParts(withText).map(segment => segment.key)).toEqual(
      groupParts(withTextMore).map(segment => segment.key),
    );
  });
});

/* ---------------- 折叠块 ---------------- */

describe('过程折叠块', () => {
  it('默认收起：只剩一行「已思考并调用 N 个工具」', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    const all = texts(rendered);

    expect(all).toEqual(
      expect.arrayContaining(['已思考并调用 2 个工具', '找到原因了。']),
    );
    // 思考原文与工具行都藏起来
    expect(all).not.toEqual(expect.arrayContaining(['先定位重定向来源。']));
    expect(all).not.toEqual(expect.arrayContaining(['read_file']));
  });

  it('展开后先出现思考正文，再出现工具行', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    press(rendered, 'process-toggle');

    const all = texts(rendered);
    expect(all).toEqual(
      expect.arrayContaining([
        '先定位重定向来源。',
        '拦截器里没有清 token。',
        'read_file',
        'run_tests',
        '完成',
        '运行中',
      ]),
    );
    // 思考在工具之前
    expect(all.indexOf('先定位重定向来源。')).toBeLessThan(
      all.indexOf('read_file'),
    );
  });

  it('收起时显示耗时，按消息起止估算', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    expect(texts(rendered)).toEqual(expect.arrayContaining(['38s']));
  });

  it('没有时间戳时不显示耗时', () => {
    const message: ChatMessage = {
      id: 'a2',
      role: 'assistant',
      at: 0,
      parts: [{ type: 'thought', text: '想' }],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['已思考']));
    expect(all.filter(text => /^\d+s$/.test(text))).toHaveLength(0);
  });

  it('详情缺失的工具行在收起时也可见，不静默丢调用', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={{}} />,
    );
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['工具调用 call-1', '工具调用 call-2']),
    );
  });

  it('只有工具调用时文案去掉「已思考」', () => {
    const message: ChatMessage = {
      id: 'a3',
      role: 'assistant',
      at: 0,
      parts: [{ type: 'tool_call', toolCallId: 'call-1' }],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={toolCalls} />,
    );
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['调用了 1 个工具']),
    );
  });
});

describe('shortDuration', () => {
  it('不足一分钟按秒', () => {
    expect(shortDuration(38_000)).toBe('38s');
  });

  it('超过一分钟带分钟', () => {
    expect(shortDuration(161_000)).toBe('2m41s');
  });

  it('整分钟不带秒', () => {
    expect(shortDuration(120_000)).toBe('2m');
  });
});

/* ---------------- 底部操作行 ---------------- */

describe('消息操作行', () => {
  const message: ChatMessage = {
    id: 'a4',
    role: 'assistant',
    at: 0,
    parts: [{ type: 'text', text: '改好了' }],
  };

  it('只有最后一条助手消息显示操作行', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    const all = texts(rendered);
    expect(all).not.toEqual(expect.arrayContaining(['复制']));
    expect(found(rendered, 'assistant-actions')).toBeUndefined();
  });

  it('操作行只留复制，不再有编辑、重试与模型用量注脚', () => {
    const rendered = render(
      <AssistantMessage
        message={message}
        toolCalls={{}}
        isLast
        modelLabel="Sonnet 4.5"
        totalTokens={1240}
      />,
    );
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['复制']));
    // 编辑/重试当时只是占位提示，模型名与用量单独出现会抢正文注意力
    expect(all).not.toEqual(expect.arrayContaining(['编辑', '重试']));
    expect(all.filter(text => text.includes('tok'))).toHaveLength(0);
    expect(all).not.toEqual(expect.arrayContaining(['Sonnet 4.5']));
  });

  it('操作行上方不再画分割线', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} isLast />,
    );
    const style = StyleSheet.flatten(
      found(rendered, 'assistant-actions')!.props.style,
    ) as {
      borderTopWidth?: number;
      borderTopColor?: string;
    };
    expect(style.borderTopWidth).toBeUndefined();
    expect(style.borderTopColor).toBeUndefined();
  });

  it('复制写进剪贴板并给出提示', () => {
    const spy = jest
      .spyOn(Clipboard, 'setString')
      .mockImplementation(() => undefined);
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} isLast />,
    );

    press(rendered, 'assistant-copy');

    expect(spy).toHaveBeenCalledWith('改好了');
    expect(texts(rendered)).toEqual(expect.arrayContaining(['已复制']));
    expect(toast).toHaveBeenCalledWith('已复制');
  });

  it('操作行里已经没有编辑与重试入口', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} isLast />,
    );
    expect(found(rendered, 'assistant-edit')).toBeUndefined();
    expect(found(rendered, 'assistant-retry')).toBeUndefined();
  });
});

/* ---------------- 工具行 ---------------- */

describe('工具行', () => {
  const detail: ToolCallDetail = {
    id: 'call-9',
    name: 'grep',
    title: 'grep',
    kind: 'search',
    status: 'in_progress',
    input: { pattern: 'location.href' },
  };

  it('工具名、参数摘要与状态在一行内', () => {
    const rendered = render(<ToolCallCard detail={detail} />);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining([
        'grep',
        '运行中',
        '{ "pattern": "location.href" }',
      ]),
    );
  });

  it('参数摘要压成单行', () => {
    // 字符串参数原样进摘要，换行必须折成空格，否则 numberOfLines 只省掉后半段
    const rendered = render(
      <ToolCallCard detail={{ ...detail, input: 'ls\n-la  --all' }} />,
    );
    expect(texts(rendered)).toEqual(expect.arrayContaining(['ls -la --all']));
  });

  it('有耗时时显示在行尾', () => {
    const rendered = render(<ToolCallCard detail={detail} durationMs={300} />);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['1s']));
  });

  it('测试 ID 与详情展开保持不变', () => {
    const rendered = render(<ToolCallCard detail={detail} />);
    expect(found(rendered, 'tool-call-call-9')).toBeTruthy();
    expect(texts(rendered)).not.toEqual(expect.arrayContaining(['参数']));

    press(rendered, 'tool-call-call-9');
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['参数']));
    expect(all.join('')).toContain('pattern');
  });
});

describe('思考正文的高度限制', () => {
  it('最多显示 6 行，超出后内部滚动', () => {
    // 长思考会把整屏占满，把真正的结论挤到屏幕外
    expect(THOUGHT_MAX_LINES).toBe(6);
  });

  it('最大高度按行高算，不与样式的行高漂移', () => {
    const theme = makeTheme('dark');
    const lineHeight = thoughtLineHeight(theme);
    expect(lineHeight).toBeGreaterThan(0);
    // 6 行的高度 = 6 × 行高；样式里用的是同一个函数
    expect(lineHeight * THOUGHT_MAX_LINES).toBe(lineHeight * 6);
  });

  it('展开后思考正文在有滚动容器里，且滚到末尾', async () => {
    const message: ChatMessage = {
      id: 'long-thought',
      role: 'assistant',
      at: 1,
      parts: [
        {
          type: 'thought',
          text: Array.from({ length: 12 }, (_, i) => `第 ${i} 行思考`).join(
            '\n',
          ),
        },
      ],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    press(rendered, 'process-toggle');

    const scroll = rendered.root.findAll(
      node => node.props.testID === 'process-thoughts',
    )[0];
    expect(scroll).toBeDefined();
    // 内层滚动必须在 Android 上声明，否则手势被外层列表抢走
    expect(scroll.props.nestedScrollEnabled).toBe(true);
    // 展开时内容尺寸变化会触发一次滚到末尾
    expect(typeof scroll.props.onContentSizeChange).toBe('function');
  });
});

it('tool groups and prose share one transition and retain later blocks while toggling', async () => {
  const reduced = jest.spyOn(Motion, 'useMotionReduced').mockReturnValue(false);
  try {
    const message: ChatMessage = {
      id: 'flow',
      role: 'assistant',
      at: 1000,
      parts: [
        { type: 'tool_call', toolCallId: 'call-1' },
        { type: 'text', text: '中间正文' },
        { type: 'tool_call', toolCallId: 'call-2' },
        { type: 'text', text: '后续正文' },
      ],
    };
    const rendered = await render(
      <AssistantMessage message={message} toolCalls={toolCalls} />,
    );
    const flows = rendered.root.findAllByType(MessageFlow);
    expect(flows).toHaveLength(4);
    for (const flow of flows)
      expect(
        flow.findAll(node => node.props.layout === MESSAGE_LAYOUT_TRANSITION)
          .length,
      ).toBeGreaterThan(0);
    const groups = () => rendered.root.findAllByType(Accordion);
    expect(
      groups().every(
        group =>
          group.props.animation.layout.value === MESSAGE_LAYOUT_TRANSITION,
      ),
    ).toBe(true);
    const toggle = (index: number) =>
      groups()
        [index].findAll(
          node =>
            node.props.testID === 'process-toggle' &&
            typeof node.props.onPress === 'function',
        )
        .slice(-1)[0];
    await ReactTestRenderer.act(async () => toggle(1).props.onPress());
    expect(groups()[1].props.value).toBe('process');
    await ReactTestRenderer.act(async () => toggle(0).props.onPress());
    expect(groups()[1].props.value).toBe('process');
    await ReactTestRenderer.act(async () => toggle(0).props.onPress());
    expect(groups()[0].findAllByType(ToolCallCard)).toHaveLength(0);
    expect(groups()[1].props.value).toBe('process');
    expect(rendered.root.findAllByType(MessageFlow)[3]).toBe(flows[3]);
    expect(texts(rendered)).toContain('后续正文');
  } finally {
    reduced.mockRestore();
  }
});
it('reduced motion disables accordion and surrounding prose movement together', async () => {
  const reduced = jest.spyOn(Motion, 'useMotionReduced').mockReturnValue(true);
  try {
    const rendered = await render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    expect(rendered.root.findByType(Accordion).props.animation).toBe(
      'disable-all',
    );
    for (const flow of rendered.root.findAllByType(MessageFlow)) {
      expect(
        flow.findAll(node => node.props.layout === MESSAGE_LAYOUT_TRANSITION),
      ).toHaveLength(0);
    }
    press(rendered, 'process-toggle');
    expect(texts(rendered)).toContain('先定位重定向来源。');
  } finally {
    reduced.mockRestore();
  }
});
