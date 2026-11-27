/**
 * [INPUT]: 依赖 AssistantMessage 的聚合纯函数与渲染、ToolCallCard、Clipboard 与 toast。
 * [OUTPUT]: 覆盖正文稳定分段、工具折叠与顺序、切换轮次重新收起、耗时与操作行。
 * [POS]: 对话过程折叠的回归；thought 始终隐藏，展开后正文与工具按顺序出现。
 * [PROTOCOL]: 稳定分段见 docs/UI-COMPOSITION.md「对话轮次与执行过程」。
 */

import React from 'react';
import { SettingsScope } from '../src/ui/settings/controls';
import { Accordion } from 'heroui-native/accordion';
import { MessageFlow } from '../src/ui/message-motion';
import * as Motion from '../src/ui/motion';
import { Clipboard, ScrollView, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import AssistantMessage, {
  groupParts,
  groupProcessEntries,
  shortDuration,
} from '../src/components/AssistantMessage';
import ToolCallCard from '../src/components/ToolCallCard';
import type { ChatMessage, MessagePart, ToolCallDetail } from '../src/types';
import { showToast } from '../src/ui/toast';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
// 文案来自 i18n；这组断言写的是简中原文。
installLocales();
setLocale('zh-CN');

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

it('unrelated tools and unused global usage keep historical content mounted without rendering; owned tools still update', () => {
  const message = processMessage();
  const rendered = render(<AssistantMessage message={message} toolCalls={toolCalls} />);
  const group = () => rendered.root.findAllByType(Accordion).find(node => node.props.testID === 'process-group')!;
  const before = group().props;
  ReactTestRenderer.act(() => rendered.update(
    <SettingsScope><AssistantMessage message={message} toolCalls={{ ...toolCalls,
      other: { ...toolCalls['call-1'], id: 'other' },
    }} totalTokens={999} /></SettingsScope>,
  ));
  expect(group().props).toBe(before);
  ReactTestRenderer.act(() => rendered.update(
    <SettingsScope><AssistantMessage message={message} toolCalls={{ ...toolCalls,
      'call-1': { ...toolCalls['call-1'], status: 'failed' },
    }} /></SettingsScope>,
  ));
  expect(group().props).not.toBe(before);
});

/* ---------------- 聚合规则 ---------------- */

describe('groupParts', () => {
  it('所有非空正文都保留在源位置，只有工具可折叠且 thought 始终隐藏', () => {
    const segments = groupParts([
      { type: 'text', text: '先查看文件' },
      { type: 'thought', text: '需要定位入口' },
      { type: 'tool_call', toolCallId: 'call-1' },
      { type: 'text', text: '已经定位，继续验证' },
      { type: 'tool_call', toolCallId: 'call-2' },
      { type: 'text', text: '已修复' },
      { type: 'text', text: '  ' },
    ]);
    expect(segments.map(segment => segment.kind)).toEqual([
      'part',
      'process',
      'part',
      'process',
      'part',
    ]);
    expect(segments.filter(segment => segment.kind === 'part')).toEqual([
      {
        kind: 'part',
        key: 'part-0',
        part: { type: 'text', text: '先查看文件' },
      },
      {
        kind: 'part',
        key: 'part-3',
        part: { type: 'text', text: '已经定位，继续验证' },
      },
      { kind: 'part', key: 'part-5', part: { type: 'text', text: '已修复' } },
    ]);
  });

  it('错误不改变已有正文的类别，附件仍保留而压缩记录隐藏', () => {
    const segments = groupParts([
      { type: 'text', text: '正在处理' },
      { type: 'file', name: '结果.txt', uri: 'file:///结果.txt' },
      { type: 'compaction', kind: 'auto' },
      { type: 'error', reason: '执行失败' },
    ]);
    expect(segments[0]).toMatchObject({
      kind: 'part',
      key: 'part-0',
      part: { type: 'text', text: '正在处理' },
    });
    expect(
      segments
        .slice(1)
        .map(segment =>
          segment.kind === 'part' ? segment.part.type : segment.kind,
        ),
    ).toEqual(['file', 'error']);
  });

  it('忽略 thought，仅将工具调用归入同一组', () => {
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
        { kind: 'tool', toolCallId: 'c1' },
        { kind: 'tool', toolCallId: 'c2' },
      ],
    });
  });

  it('正文留在两批工具之间，不进入任一工具折叠块', () => {
    const parts: MessagePart[] = [
      { type: 'thought', text: '前' },
      { type: 'tool_call', toolCallId: 'c0' },
      { type: 'text', text: '正文' },
      { type: 'tool_call', toolCallId: 'c1' },
    ];
    const segments = groupParts(parts);
    expect(segments).toEqual([
      {
        kind: 'process',
        key: 'process-1',
        entries: [{ kind: 'tool', toolCallId: 'c0' }],
      },
      { kind: 'part', key: 'part-2', part: { type: 'text', text: '正文' } },
      {
        kind: 'process',
        key: 'process-3',
        entries: [{ kind: 'tool', toolCallId: 'c1' }],
      },
    ]);
  });

  it('file / compaction / error 也切断聚合', () => {
    const parts: MessagePart[] = [
      { type: 'thought', text: '想' },
      { type: 'tool_call', toolCallId: 'c0' },
      { type: 'file', name: 'a.png', uri: 'file:///a.png' },
      { type: 'thought', text: '接着想' },
      { type: 'tool_call', toolCallId: 'c1' },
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
  it('历史轮次始终显示全部正文，展开后工具插回原始顺序', () => {
    const message = processMessage();
    message.parts = [
      { type: 'text', text: '先查看代码' },
      { type: 'thought', text: '入口可能有问题' },
      { type: 'tool_call', toolCallId: 'call-1' },
      { type: 'text', text: '接着检查测试' },
      { type: 'tool_call', toolCallId: 'missing-call' },
      { type: 'text', text: '找到原因了。' },
    ];
    const rendered = render(
      <AssistantMessage
        message={message}
        toolCalls={toolCalls}
        collapseIntermediate
      />,
    );
    expect(texts(rendered)).toContain('执行过程');
    expect(texts(rendered)).toContain('找到原因了。');
    expect(texts(rendered)).toContain('先查看代码');
    expect(texts(rendered)).not.toContain('工具调用 missing-call');
    press(rendered, 'process-toggle');
    const firstBatch = rendered.root.findAll(
      node =>
        node.props.testID === 'tool-batch-toggle' &&
        typeof node.props.onPress === 'function',
    )[0];
    ReactTestRenderer.act(() => firstBatch.props.onPress());
    const all = texts(rendered);
    const ordered = [
      '先查看代码',
      '读取了 src/shared/auth/useRequireAuth.ts',
      '接着检查测试',
      '工具调用 missing-call',
      '找到原因了。',
    ];
    expect(all).not.toContain('入口可能有问题');
    ordered.forEach(text => expect(all).toContain(text));
    for (let index = 1; index < ordered.length; index += 1) {
      expect(all.indexOf(ordered[index - 1])).toBeLessThan(
        all.indexOf(ordered[index]),
      );
    }
  });

  it('最新轮次结束或变成历史时重新收起已展开的过程，之后仍可手动展开', () => {
    const message = processMessage();
    const element = (collapseIntermediate: boolean) => (
      <SettingsScope>
        <AssistantMessage
          message={message}
          toolCalls={toolCalls}
          collapseIntermediate={collapseIntermediate}
        />
      </SettingsScope>
    );
    let rendered!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      rendered = ReactTestRenderer.create(element(false));
    });
    tree = rendered;
    press(rendered, 'process-toggle');
    expect(texts(rendered)).toContain(
      '读取了 src/shared/auth/useRequireAuth.ts',
    );
    ReactTestRenderer.act(() => rendered.update(element(true)));
    expect(texts(rendered)).toContain('执行过程');
    expect(texts(rendered)).not.toContain(
      '读取了 src/shared/auth/useRequireAuth.ts',
    );
    press(rendered, 'process-toggle');
    expect(texts(rendered)).toContain(
      '读取了 src/shared/auth/useRequireAuth.ts',
    );
    expect(texts(rendered)).not.toContain('先定位重定向来源。');
  });

  it('默认收起外层，只显示执行过程与最终正文，不显示思考摘要', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    const all = texts(rendered);

    expect(all).toEqual(expect.arrayContaining(['执行过程', '找到原因了。']));
    // 思考原文与工具行都藏起来
    expect(all).not.toEqual(expect.arrayContaining(['先定位重定向来源。']));
    expect(all).not.toEqual(
      expect.arrayContaining(['读取了 src/shared/auth/useRequireAuth.ts']),
    );
  });

  it('展开后显示工具行，思考原文仍隐藏', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    press(rendered, 'process-toggle');

    const all = texts(rendered);
    expect(all).toEqual(
      expect.arrayContaining([
        '读取了 src/shared/auth/useRequireAuth.ts',
        'run_tests',
      ]),
    );
    expect(all).not.toContain('先定位重定向来源。');
    expect(all).not.toContain('拦截器里没有清 token。');
  });

  it('不再把整条消息的耗时当作工具耗时', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={toolCalls} />,
    );
    expect(texts(rendered)).not.toContain('38s');
  });

  it('没有时间戳时不显示耗时', () => {
    const message: ChatMessage = {
      id: 'a2',
      role: 'assistant',
      at: 0,
      parts: [{ type: 'tool_call', toolCallId: 'call-1' }],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['执行过程']));
    expect(all.filter(text => /^\d+s$/.test(text))).toHaveLength(0);
  });

  it('详情缺失的工具仍计入操作数，展开后保留占位', () => {
    const rendered = render(
      <AssistantMessage message={processMessage()} toolCalls={{}} />,
    );
    expect(texts(rendered)).toContain('执行过程');
    press(rendered, 'process-toggle');
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['工具调用 call-1', '工具调用 call-2']),
    );
  });

  it('最新且未执行完的过程展开后不给收起入口（T31）', () => {
    const message: ChatMessage = {
      id: 'live',
      role: 'assistant',
      at: 0,
      streaming: true,
      parts: [
        { type: 'tool_call', toolCallId: 'call-1' },
        { type: 'tool_call', toolCallId: 'call-2' },
      ],
    };
    const rendered = render(
      <AssistantMessage
        message={message}
        toolCalls={toolCalls}
        turnRunning
        lockProcess
      />,
    );
    const outer = () =>
      rendered.root.find(
        node =>
          node.props.testID === 'process-toggle' &&
          typeof node.props.onPress === 'function',
      );
    const batch = () =>
      rendered.root
        .findAll(
          node =>
            node.props.testID === 'tool-batch-toggle' &&
            typeof node.props.onPress === 'function',
        )
        .at(-1)!;
    // 收起态仍可点开看进度：只藏「收起」，不藏「展开」
    expect(outer().props.accessibilityState.expanded).toBe(false);
    expect(outer().props.accessibilityState.disabled).toBe(false);
    press(rendered, 'process-toggle');
    // 展开后：外层与最新工具卡片都没有收起入口
    expect(outer().props.accessibilityState.expanded).toBe(true);
    expect(outer().props.accessibilityState.disabled).toBe(true);
    expect(outer().props.accessibilityLabel).toBe('执行过程进行中');
    expect(batch().props.accessibilityState.expanded).toBe(true);
    expect(batch().props.accessibilityState.disabled).toBe(true);
    /*
      入口本身被禁用（disabled=true + 没有箭头），真实点击不会触发；
      测试里直接调 props.onPress 会绕过 Pressable，所以这里只断言禁用态。
    */
  });

  it('这一轮结束后收起入口恢复，仍可正常收起（T31）', () => {
    const message: ChatMessage = {
      id: 'done',
      role: 'assistant',
      at: 0,
      parts: [
        { type: 'tool_call', toolCallId: 'call-1' },
        { type: 'text', text: '做完了' },
      ],
    };
    const element = (lock: boolean) => (
      <SettingsScope>
        <AssistantMessage
          message={message}
          toolCalls={toolCalls}
          turnRunning={lock}
          lockProcess={lock}
        />
      </SettingsScope>
    );
    let rendered!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      rendered = ReactTestRenderer.create(element(true));
    });
    tree = rendered;
    const toggle = () =>
      rendered.root.find(
        node =>
          node.props.testID === 'process-toggle' &&
          typeof node.props.onPress === 'function',
      );
    // 先点开：收起态本来就没有「收起」可言
    press(rendered, 'process-toggle');
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    expect(toggle().props.accessibilityState.disabled).toBe(true);
    // 这一轮结束后解锁，收起重新可用
    ReactTestRenderer.act(() => rendered.update(element(false)));
    expect(toggle().props.accessibilityState.disabled).toBe(false);
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    press(rendered, 'process-toggle');
    expect(toggle().props.accessibilityState.expanded).toBe(false);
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
    expect(texts(rendered)).toEqual(expect.arrayContaining(['执行过程']));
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

  it('历史助手消息也显示复制原文操作行', () => {
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['复制原文']));
    expect(found(rendered, 'assistant-actions')).toBeDefined();
  });

  const NOW = new Date(2026, 10, 13, 13, 9, 20).getTime();
  const stamped = (endedAt: number): ChatMessage => ({
    ...message,
    startedAt: endedAt - 90_000,
    endedAt,
  });

  it('操作行右对齐显示今天的结束时间与用时', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const rendered = render(
        <AssistantMessage message={stamped(NOW)} toolCalls={{}} />,
      );
      expect(texts(rendered)).toEqual(
        expect.arrayContaining(['结束于 13:09 · 用时 1分钟 30秒']),
      );
    } finally {
      now.mockRestore();
    }
  });

  it('跨天时在时间前补「昨天」或「N 天前」', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const yesterday = new Date(2026, 10, 12, 13, 9).getTime();
      expect(
        texts(
          render(
            <AssistantMessage message={stamped(yesterday)} toolCalls={{}} />,
          ),
        ),
      ).toEqual(
        expect.arrayContaining(['结束于 昨天 13:09 · 用时 1分钟 30秒']),
      );
      const daysAgo = new Date(2026, 10, 10, 13, 9).getTime();
      expect(
        texts(
          render(
            <AssistantMessage message={stamped(daysAgo)} toolCalls={{}} />,
          ),
        ),
      ).toEqual(
        expect.arrayContaining(['结束于 3 天前 13:09 · 用时 1分钟 30秒']),
      );
    } finally {
      now.mockRestore();
    }
  });

  it('旧记录没有结束时刻时不显示右侧元信息，也不拿 at 冒充', () => {
    const rendered = render(
      <AssistantMessage message={{ ...message, at: 1 }} toolCalls={{}} />,
    );
    const all = texts(rendered);
    expect(all.some(text => text.startsWith('结束于'))).toBe(false);
    expect(all.some(text => text.includes('用时'))).toBe(false);
  });

  it('只有结束时刻、没有起点时只显示结束于', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const rendered = render(
        <AssistantMessage message={{ ...message, endedAt: NOW }} toolCalls={{}} />,
      );
      expect(texts(rendered)).toEqual(expect.arrayContaining(['结束于 13:09']));
    } finally {
      now.mockRestore();
    }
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
    expect(all).toEqual(expect.arrayContaining(['复制原文']));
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

  it('复制保留 Markdown 和折叠的正文原文，排除 thought 内容', () => {
    const first = '**说明**\n\n- 保留列表';
    const final = '## 结论\n\n使用 `原始代码`。';
    const spy = jest
      .spyOn(Clipboard, 'setString')
      .mockImplementation(() => undefined);
    const rendered = render(
      <AssistantMessage
        message={{
          ...message,
          parts: [
            { type: 'text', text: first },
            { type: 'thought', text: '不复制的思考' },
            { type: 'text', text: final },
          ],
        }}
        toolCalls={{}}
        collapseIntermediate
      />,
    );
    press(rendered, 'assistant-copy');
    expect(spy).toHaveBeenCalledWith(first + '\n\n' + final);
  });

  it('只有过程没有正文时不显示复制按钮和操作行', () => {
    const rendered = render(
      <AssistantMessage
        message={{
          ...message,
          parts: [{ type: 'tool_call', toolCallId: 'call-1' }],
        }}
        toolCalls={{}}
      />,
    );
    const buttons = rendered.root.findAll(
      node =>
        node.props.testID === 'assistant-copy' &&
        typeof node.props.onPress === 'function',
    );
    expect(buttons).toHaveLength(0);
    expect(found(rendered, 'assistant-actions')).toBeUndefined();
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

  it('只展示可读操作，不渲染原始参数', () => {
    const rendered = render(<ToolCallCard detail={detail} />);
    expect(texts(rendered)).toContain('正在检索 location.href');
    expect(texts(rendered).join('')).not.toContain('pattern');
    expect(texts(rendered)).not.toContain('运行中');
  });

  it('优先使用 runtime 摘要，展开也不显示完整参数或输出', () => {
    const rendered = render(
      <ToolCallCard
        detail={{
          ...detail,
          summary: '定位登录跳转',
          input: { pattern: 'location.href', raw: 'SECRET_INPUT' },
          output: 'SECRET_OUTPUT',
        }}
      />,
    );
    expect(texts(rendered)).toContain('定位登录跳转');
    press(rendered, 'tool-call-call-9');
    expect(texts(rendered)).toContain('正在检索 location.href');
    expect(texts(rendered).join('')).not.toMatch(/SECRET|参数|输出|pattern/);
  });

  it.each(['completed', 'pending', 'failed'] as const)(
    '%s 不显示耗时',
    status => {
      const rendered = render(
        <ToolCallCard detail={{ ...detail, status }} durationMs={300} />,
      );
      expect(texts(rendered).join('')).not.toContain('已用');
      expect(texts(rendered)).not.toContain('完成');
    },
  );

  it('只有正在运行的工具显示已用时间', () => {
    const rendered = render(<ToolCallCard detail={detail} durationMs={300} />);
    expect(texts(rendered)).toContain('已用 1s');
  });

  it('运行时间递增，完成后立即隐藏并停止计时', () => {
    jest.useFakeTimers();
    jest.setSystemTime(10000);
    try {
      const rendered = render(
        <ToolCallCard detail={{ ...detail, startedAt: 8000 }} />,
      );
      expect(texts(rendered)).toContain('已用 2s');
      ReactTestRenderer.act(() => jest.advanceTimersByTime(2000));
      expect(texts(rendered)).toContain('已用 4s');
      ReactTestRenderer.act(() =>
        rendered.update(
          <SettingsScope>
            <ToolCallCard
              detail={{ ...detail, startedAt: 8000, status: 'completed' }}
            />
          </SettingsScope>,
        ),
      );
      expect(texts(rendered).join('')).not.toContain('已用');
      ReactTestRenderer.act(() => jest.advanceTimersByTime(2000));
      expect(texts(rendered).join('')).not.toContain('已用');
    } finally {
      jest.useRealTimers();
    }
  });

  it('合并行显示次数，展开显示每个调用的操作摘要', () => {
    const first: ToolCallDetail = {
      ...detail,
      id: 'edit-1',
      name: 'Edit',
      title: 'Edit',
      status: 'completed',
      summary: '调整首页',
      input: {
        file_path: '/project/index.ts',
        old_string: 'old',
        new_string: 'new\nline',
      },
    };
    const second: ToolCallDetail = {
      ...first,
      id: 'edit-2',
      name: 'ExecuteCode',
      input: { code: 'SECRET_CODE' },
      output: 'SECRET_OUTPUT',
    };
    const rendered = render(
      <ToolCallCard detail={first} groupedCalls={[first, second]} />,
    );
    expect(texts(rendered)).toContain('×2');
    press(rendered, 'tool-call-edit-1');
    expect(texts(rendered)).toContain('编辑了 index.ts 文件 (+2 -1)');
    expect(texts(rendered)).not.toContain('执行了一些代码');
    expect(texts(rendered).join('')).not.toContain('SECRET');
  });

  it('没有 payload 格式化信息的工具行没有展开入口，模型摘要不会让它变成可展开', () => {
    const rendered = render(
      <ToolCallCard
        detail={{
          ...detail,
          name: 'UnknownTool',
          title: 'MODEL_TITLE',
          summary: '保留行标题',
          description: 'MODEL_DESCRIPTION',
          input: { path: 'a.ts', description: 'MODEL_INPUT_DESCRIPTION' },
        }}
      />,
    );
    const row = found(rendered, 'tool-call-call-9');
    expect(texts(rendered)).toContain('保留行标题');
    expect(row.props.disabled).toBe(true);
    expect(row.props.onPress).toBeUndefined();
    expect(row.props.accessibilityRole).toBe('text');
    expect(row.props.accessibilityState?.expanded).toBeUndefined();
    expect(found(rendered, 'tool-call-information-call-9')).toBeUndefined();
  });

  it.each([
    undefined,
    '执行了一些代码',
    'ExecuteCode · 执行了一些代码',
    '修改棋盘样式',
  ])('ExecuteCode 标题为 %s 时均不提供展开入口', summary => {
    const rendered = render(
      <ToolCallCard
        detail={{
          ...detail,
          name: 'ExecuteCode',
          summary,
          input: { code: 'text(1)' },
          status: 'completed',
        }}
      />,
    );
    const row = found(rendered, 'tool-call-call-9');
    expect(row.props.disabled).toBe(true);
    expect(row.props.onPress).toBeUndefined();
    expect(row.props.accessibilityRole).toBe('text');
  });

  it('合并多个相同调用时，次数已在标题行表达，不展开重复内容', () => {
    const first = {
      ...detail,
      name: 'Read',
      status: 'completed' as const,
      input: { path: 'a.ts' },
    };
    const rendered = render(
      <ToolCallCard
        detail={first}
        groupedCalls={[first, { ...first, id: 'same' }]}
      />,
    );
    expect(texts(rendered)).toContain('×2');
    expect(found(rendered, 'tool-call-call-9').props.onPress).toBeUndefined();
  });

  it('命令详情来自 command，展开区域不复用模型标题、总结或 description', () => {
    const rendered = render(
      <ToolCallCard
        detail={{
          ...detail,
          name: 'Bash',
          status: 'completed',
          title: 'MODEL_TITLE',
          summary: 'MODEL_SUMMARY',
          description: 'MODEL_DESCRIPTION',
          input: {
            command: 'adb devices -l',
            description: 'MODEL_INPUT_DESCRIPTION',
          },
          output: 'RAW_OUTPUT',
        }}
      />,
    );
    press(rendered, 'tool-call-call-9');
    const info = found(rendered, 'tool-call-information-call-9');
    const all = info
      .findAllByType('Text' as never)
      .map(node => node.props.children)
      .join('');
    expect(all).toBe('执行了命令：adb devices -l');
    expect(all).not.toMatch(/MODEL_|RAW_OUTPUT/);
  });

  it('合并行跳过无法格式化的调用，不显示其模型摘要作为详情', () => {
    const first = {
      ...detail,
      name: 'Read',
      status: 'completed' as const,
      input: { path: 'a.ts' },
      summary: '整理文件',
    };
    const unsupported = {
      ...first,
      id: 'unsupported',
      name: 'CustomTool',
      description: 'MODEL_DESCRIPTION',
      input: { code: 'SECRET_CODE' },
    };
    const rendered = render(
      <ToolCallCard detail={first} groupedCalls={[first, unsupported]} />,
    );
    press(rendered, 'tool-call-call-9');
    const info = found(rendered, 'tool-call-information-call-9');
    expect(
      info.findAllByType('Text' as never).map(node => node.props.children),
    ).toEqual(['读取了 a.ts']);
    expect(texts(rendered)).toContain('×2');
  });

  it('参数还未到齐时不可展开，收到有效 payload 后才启用，失效后收起', () => {
    const element = (input: unknown) => (
      <SettingsScope>
        <ToolCallCard
          detail={{ ...detail, name: 'Bash', summary: '检查连接的设备', input }}
        />
      </SettingsScope>
    );
    const rendered = render(
      <ToolCallCard
        detail={{
          ...detail,
          name: 'Bash',
          summary: '检查连接的设备',
          input: {},
        }}
      />,
    );
    expect(found(rendered, 'tool-call-call-9').props.disabled).toBe(true);
    ReactTestRenderer.act(() =>
      rendered.update(element({ command: 'adb devices' })),
    );
    expect(found(rendered, 'tool-call-call-9').props.disabled).toBe(false);
    press(rendered, 'tool-call-call-9');
    expect(found(rendered, 'tool-call-information-call-9')).toBeDefined();
    ReactTestRenderer.act(() => rendered.update(element({})));
    expect(found(rendered, 'tool-call-information-call-9')).toBeUndefined();
    expect(found(rendered, 'tool-call-call-9').props.onPress).toBeUndefined();
  });
});

describe('思考内容隐藏', () => {
  it.each([false, true])(
    'collapseIntermediate=%s 时仅有 thought 不产生空过程组',
    collapseIntermediate => {
      const message: ChatMessage = {
        id: 'long-thought',
        role: 'assistant',
        at: 1,
        parts: [
          {
            type: 'thought',
            text: '这段思考不应显示',
          },
        ],
      };
      const rendered = render(
        <AssistantMessage
          message={message}
          toolCalls={{}}
          collapseIntermediate={collapseIntermediate}
        />,
      );
      expect(groupParts(message.parts)).toEqual([]);
      expect(found(rendered, 'process-group')).toBeUndefined();
      // 只有 thought 的消息不生成空壳：没有名行、复制操作，也没有容器。
      expect(found(rendered, 'assistant-header')).toBeUndefined();
      expect(found(rendered, 'assistant-actions')).toBeUndefined();
      expect(
        found(rendered, `assistant-message-${message.id}`),
      ).toBeUndefined();
      expect(texts(rendered)).not.toContain('这段思考不应显示');
      // 只在展示分组时过滤，不改动原始消息或持久化内容。
      expect(message.parts).toEqual([
        { type: 'thought', text: '这段思考不应显示' },
      ]);
    },
  );

  it('空 parts 不生成名行、空白行或复制操作', () => {
    const message: ChatMessage = {
      id: 'empty-parts',
      role: 'assistant',
      at: 1,
      parts: [],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    expect(found(rendered, 'assistant-header')).toBeUndefined();
    expect(found(rendered, 'assistant-actions')).toBeUndefined();
    expect(found(rendered, 'assistant-message-empty-parts')).toBeUndefined();
    expect(texts(rendered)).toEqual([]);
  });

  it('只有空白正文的助手消息不生成名行、空白行或复制操作', () => {
    const message: ChatMessage = {
      id: 'blank-text',
      role: 'assistant',
      at: 1,
      parts: [{ type: 'text', text: '   ' }],
    };
    const rendered = render(
      <AssistantMessage message={message} toolCalls={{}} />,
    );
    expect(found(rendered, 'assistant-header')).toBeUndefined();
    expect(found(rendered, 'assistant-actions')).toBeUndefined();
    expect(found(rendered, 'assistant-message-blank-text')).toBeUndefined();
    expect(texts(rendered)).toEqual([]);
  });

  it.each([false, true])(
    'collapseIntermediate=%s 时展开、收起和再次展开都不显示 thought',
    collapseIntermediate => {
      const rendered = render(
        <AssistantMessage
          message={processMessage()}
          toolCalls={toolCalls}
          collapseIntermediate={collapseIntermediate}
        />,
      );
      for (let index = 0; index < 4; index += 1) {
        expect(texts(rendered)).not.toContain('先定位重定向来源。');
        expect(texts(rendered)).not.toContain('拦截器里没有清 token。');
        expect(texts(rendered).some(text => text.includes('已思考'))).toBe(
          false,
        );
        press(rendered, 'process-toggle');
      }
    },
  );
});

it('the unlimited outer process contains separate bounded tool cards and intervening prose, while the final answer stays outside', async () => {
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
    const final = rendered.root.findByProps({
      testID: 'assistant-segment-flow-part-3',
    });
    const expanding = rendered.root.findByProps({
      testID: 'assistant-segment-flow-process-0',
    });
    expect(StyleSheet.flatten(expanding.props.style).overflow).toBe('hidden');
    const header = rendered.root.findByProps({ testID: 'assistant-header' });
    expect(
      header.findAll(
        node =>
          node.props.testID === 'process-toggle' &&
          typeof node.props.onPress === 'function',
      ),
    ).toHaveLength(1);
    press(rendered, 'process-toggle');
    const bodies = rendered.root
      .findAllByType(Accordion.Content)
      .filter(node => node.props.testID === 'process-body');
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(StyleSheet.flatten(body.props.style).height).toBeUndefined();
      expect(StyleSheet.flatten(body.props.style).maxHeight).toBeUndefined();
      expect(body.findAll(node => node.props.text === '中间正文')).toHaveLength(
        0,
      );
    }
    const prose = rendered.root.findByProps({
      testID: 'assistant-segment-flow-part-1',
    });
    const batches = () =>
      rendered.root
        .findAllByType(Accordion)
        .filter(node => node.props.testID === 'tool-batch');
    expect(batches()).toHaveLength(2);
    for (const batch of batches())
      expect(
        batch.findAll(node => node.props.text === '中间正文'),
      ).toHaveLength(0);
    const firstBatch = batches()[0].find(
      node =>
        node.props.testID === 'tool-batch-toggle' &&
        typeof node.props.onPress === 'function',
    );
    ReactTestRenderer.act(() => firstBatch.props.onPress());
    expect(rendered.root.findAllByType(ScrollView)).toHaveLength(2);
    expect(texts(rendered)).toContain('中间正文');
    for (const flow of rendered.root.findAllByType(MessageFlow))
      expect(
        flow.findAll(node => node.props.layout !== undefined),
      ).toHaveLength(0);
    expect(
      rendered.root
        .findAllByType(Accordion)
        .every(group => group.props.animation === 'disable-all'),
    ).toBe(true);
    press(rendered, 'process-toggle');
    expect(batches()).toHaveLength(0);
    expect(texts(rendered)).toContain('中间正文');
    expect(
      rendered.root.findByProps({ testID: 'assistant-segment-flow-part-1' }),
    ).toBe(prose);
    expect(
      rendered.root.findByProps({ testID: 'assistant-segment-flow-part-3' }),
    ).toBe(final);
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
        flow.findAll(node => node.props.layout !== undefined),
      ).toHaveLength(0);
    }
    press(rendered, 'process-toggle');
    expect(texts(rendered)).toContain(
      '读取了 src/shared/auth/useRequireAuth.ts',
    );
    expect(texts(rendered)).not.toContain('先定位重定向来源。');
  } finally {
    reduced.mockRestore();
  }
});

describe('工具活动合并', () => {
  it('压缩记录不参与分组，正文仍分隔前后工具批次且原始记录不变', () => {
    const parts: MessagePart[] = [
      { type: 'tool_call', toolCallId: 'before' },
      { type: 'compaction', kind: 'auto' },
      { type: 'compaction', kind: 'auto', tokensSaved: 432828 },
      { type: 'text', text: '正在进行最后一轮检查' },
      { type: 'tool_call', toolCallId: 'after' },
      { type: 'text', text: '已完成全部修改' },
    ];
    expect(groupParts(parts)).toEqual([
      {
        kind: 'process',
        key: 'process-0',
        entries: [{ kind: 'tool', toolCallId: 'before' }],
      },
      {
        kind: 'part',
        key: 'part-3',
        part: { type: 'text', text: '正在进行最后一轮检查' },
      },
      {
        kind: 'process',
        key: 'process-4',
        entries: [{ kind: 'tool', toolCallId: 'after' }],
      },
      {
        kind: 'part',
        key: 'part-5',
        part: { type: 'text', text: '已完成全部修改' },
      },
    ]);
    expect(parts.filter(part => part.type === 'compaction')).toHaveLength(2);
  });

  const call = (
    id: string,
    patch: Partial<ToolCallDetail> = {},
  ): ToolCallDetail => ({
    id,
    name: 'Read',
    title: 'Read',
    kind: 'read',
    status: 'completed',
    input: { file_path: 'a.ts' },
    ...patch,
  });
  const entries = (ids: string[]) =>
    ids.map(toolCallId => ({ kind: 'tool' as const, toolCallId }));
  it('合并相邻相同输入或相同批次摘要，保留全部调用', () => {
    const a = call('a'),
      b = call('b');
    expect(groupProcessEntries(entries(['a', 'b']), { a, b })).toMatchObject([
      { kind: 'tools', key: 'a', calls: [a, b] },
    ]);
    const c = call('c', { summary: '整理资料' });
    const d = call('d', {
      summary: '整理资料',
      name: 'Edit',
      input: { file_path: 'b.ts' },
    });
    expect(groupProcessEntries(entries(['c', 'd']), { c, d })).toMatchObject([
      { calls: [c, d] },
    ]);
  });
  it('不同参数、不同状态、缺失详情或正文均阻断合并', () => {
    const a = call('a'),
      b = call('b', { input: { file_path: 'b.ts' } }),
      c = call('c', { status: 'failed' });
    expect(
      groupProcessEntries(entries(['a', 'b', 'c']), { a, b, c }),
    ).toHaveLength(3);
    expect(
      groupProcessEntries(entries(['a', 'missing', 'a']), { a }),
    ).toHaveLength(3);
    expect(
      groupProcessEntries(
        [
          { kind: 'tool', toolCallId: 'a' },
          { kind: 'message', text: '继续' },
          { kind: 'tool', toolCallId: 'b' },
        ],
        { a, b: call('b') },
      ),
    ).toHaveLength(3);
  });
  it('MCP 参数不同但显示文案相同且不能展开时合并，保留每次调用和总次数', () => {
    const a = call('a', {
      name: 'mcp__browser__browser_evaluate',
      input: { code: 'fetch("/tasks/a")' },
    });
    const b = call('b', { name: a.name, input: { code: 'fetch("/tasks/b")' } });
    const rows = groupProcessEntries(entries(['a', 'b']), { a, b });
    expect(rows).toEqual([{ kind: 'tools', key: 'a', calls: [a, b] }]);
    const rendered = render(<ToolCallCard detail={a} groupedCalls={[a, b]} />);
    expect(texts(rendered)).toContain('调用了 browser_evaluate 工具');
    expect(texts(rendered)).toContain('×2');
    expect(found(rendered, 'tool-call-a').props.disabled).toBe(true);
    expect(
      groupProcessEntries(entries(['a', 'b']), {
        a,
        b: { ...b, status: 'failed' },
      }),
    ).toHaveLength(2);
    const bashA = {
      ...a,
      name: 'Bash',
      description: '执行测试',
      input: { command: 'test a' },
    };
    const bashB = {
      ...b,
      name: 'Bash',
      description: '执行测试',
      input: { command: 'test b' },
    };
    expect(
      groupProcessEntries(entries(['a', 'b']), { a: bashA, b: bashB }),
    ).toHaveLength(2);
  });
  it('代码模式的内层调用挂到 ExecuteCode 行下，不再平铺成顶层行', () => {
    const program = call('exec', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const first = call('c1', { parentToolCallId: 'exec' });
    const second = call('c2', {
      parentToolCallId: 'exec',
      input: { file_path: 'b.ts' },
    });
    const top = call('top');
    const rows = groupProcessEntries(entries(['exec', 'c1', 'c2', 'top']), {
      exec: program,
      c1: first,
      c2: second,
      top,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: 'tools',
      key: 'exec',
      calls: [program],
      children: [first, second],
    });
    expect(rows[1]).toMatchObject({ kind: 'tools', key: 'top' });
  });

  it('只有一个内层调用时提成一行，不再铺「批量执行 + 子项」两级', () => {
    const program = call('exec', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const child = call('c1', {
      name: 'Bash',
      kind: 'command',
      parentToolCallId: 'exec',
      input: { command: 'tsc --noEmit' },
    });
    const rows = groupProcessEntries(entries(['exec', 'c1']), {
      exec: program,
      c1: child,
    });
    // 父行被吸收：直接显示这次内层调用，不再出现空的「批量执行」
    expect(rows).toEqual([{ kind: 'tools', key: 'exec', calls: [child] }]);
  });

  it('父调用不是 ExecuteCode 或不在本块时，内层调用照常显示并缩进一档', () => {
    const agent = call('agent', { name: 'Agent', kind: 'other' });
    const child = call('child', { parentToolCallId: 'agent' });
    expect(
      groupProcessEntries(entries(['agent', 'child']), {
        agent,
        child,
      }),
    ).toMatchObject([
      { key: 'agent' },
      { key: 'child', calls: [child], nested: true },
    ]);
    // 父调用不在这一块里（例如翻页被切开）：子行照常显示，不凭空消失
    expect(groupProcessEntries(entries(['child']), { child })).toMatchObject([
      { key: 'child', nested: true },
    ]);
  });

  it('两个以上内层调用才铺父行，且不与相邻调用合并', () => {
    const program = call('exec', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const sibling = call('sibling', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const first = call('c1', { parentToolCallId: 'exec' });
    const second = call('c2', {
      parentToolCallId: 'exec',
      input: { file_path: 'b.ts' },
    });
    const rows = groupProcessEntries(entries(['exec', 'c1', 'c2', 'sibling']), {
      exec: program,
      c1: first,
      c2: second,
      sibling,
    });
    expect(rows.map(row => row.kind === 'tools' && row.key)).toEqual([
      'exec',
      'sibling',
    ]);
    expect(rows[0]).toMatchObject({ children: [first, second] });
  });

  it('单个内层调用直接把这次调用显示成一行，不出现「批量执行」', () => {
    const program = call('exec', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const child = call('c1', {
      name: 'Bash',
      kind: 'command',
      parentToolCallId: 'exec',
      input: { command: 'tsc --noEmit' },
    });
    const rendered = render(
      <AssistantMessage
        message={{
          id: 'single',
          role: 'assistant',
          at: 1,
          parts: [
            { type: 'tool_call', toolCallId: 'exec' },
            { type: 'tool_call', toolCallId: 'c1' },
          ],
        }}
        toolCalls={{ exec: program, c1: child }}
        collapseIntermediate
      />,
    );
    const expand = (testID: string) => {
      const trigger = rendered.root.findAll(
        node =>
          node.props.testID === testID &&
          typeof node.props.onPress === 'function',
      )[0];
      if (trigger && trigger.props.accessibilityState?.expanded !== true)
        ReactTestRenderer.act(() => trigger.props.onPress());
    };
    expand('process-toggle');
    expand('tool-batch-toggle');
    const all = texts(rendered);
    expect(all).not.toContain('批量执行');
    // 行标题来自被吸收的那次调用
    expect(all.some(text => text.includes('tsc --noEmit'))).toBe(true);
    expect(found(rendered, 'tool-call-c1')).toBeDefined();
    expect(
      rendered.root.findAll(
        node =>
          node.props.testID === 'tool-step-nested' &&
          typeof node.type === 'string',
      ),
    ).toHaveLength(0);
  });

  it('两个以上内层调用：父行说「批量执行」，子项缩进一档', () => {
    const program = call('exec', {
      name: 'ExecuteCode',
      kind: 'code',
      input: { code: 'run()' },
    });
    const first = call('c1', {
      name: 'Bash',
      kind: 'command',
      parentToolCallId: 'exec',
      input: { command: 'ls' },
    });
    const child = call('c2', {
      name: 'Read',
      parentToolCallId: 'exec',
      input: { file_path: 'b.ts' },
    });
    const rendered = render(
      <AssistantMessage
        message={{
          id: 'nested',
          role: 'assistant',
          at: 1,
          parts: [
            { type: 'tool_call', toolCallId: 'exec' },
            { type: 'tool_call', toolCallId: 'c1' },
            { type: 'tool_call', toolCallId: 'c2' },
          ],
        }}
        toolCalls={{ exec: program, c1: first, c2: child }}
        collapseIntermediate
      />,
    );
    // 历史轮次默认收起：先展开外层过程，再展开工具卡片（已展开就不再点，避免又收起来）
    const expand = (testID: string) => {
      const trigger = rendered.root.findAll(
        node =>
          node.props.testID === testID && typeof node.props.onPress === 'function',
      )[0];
      if (trigger && trigger.props.accessibilityState?.expanded !== true)
        ReactTestRenderer.act(() => trigger.props.onPress());
    };
    expand('process-toggle');
    expand('tool-batch-toggle');
    expect(texts(rendered)).toContain('批量执行');
    expect(found(rendered, 'tool-call-exec')).toBeDefined();
    // 子行各出现一次，且带缩进标记
    for (const id of ['c1', 'c2']) {
      expect(
        rendered.root.findAll(
          node =>
            node.props.testID === `tool-call-${id}` &&
            typeof node.type === 'string',
        ),
      ).toHaveLength(1);
    }
    expect(
      rendered.root.findAll(
        node =>
          node.props.testID === 'tool-step-nested' &&
          typeof node.type === 'string',
      ),
    ).toHaveLength(2);
  });

  it('仅含已完成压缩记录的历史消息不占用消息行', () => {
    const rendered = render(
      <AssistantMessage
        message={{
          id: 'compact',
          role: 'assistant',
          at: 1,
          parts: [{ type: 'compaction', kind: 'auto' }],
        }}
        toolCalls={{}}
      />,
    );
    expect(texts(rendered)).toEqual([]);
    expect(found(rendered, 'assistant-message-compact')).toBeUndefined();
  });
});
