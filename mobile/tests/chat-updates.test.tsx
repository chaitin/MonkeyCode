/**
 * [INPUT]: 依赖 store/chat 的 applySessionUpdate 与 PlanCard / CompactionNotice。
 * [OUTPUT]: 验证 plan / usage / compaction / mode / info 五类通知的归一与渲染。
 * [POS]: 对话流结构体覆盖回归；漏一种就会静默不显示。
 * [PROTOCOL]: 结构定义见 ACP SessionUpdate 与调研文档 §8.1。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { CompactionNotice, PlanCard } from '../src/components/PlanCard';
import {
  applySessionUpdate,
  applyToolSummary,
  statusAfterPrompt,
} from '../src/store/chat';
import type { ChatMessage, PlanEntry } from '../src/types';

const empty: ChatMessage[] = [];
const noTools = {};

describe('applySessionUpdate: plan', () => {
  it('归一完整条目', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'plan',
      entries: [
        { content: '读代码', status: 'completed', priority: 'high' },
        { content: '改实现', status: 'in_progress', priority: 'medium' },
        { content: '写测试', status: 'pending', priority: 'low' },
      ],
    });
    expect(result.plan).toEqual([
      { content: '读代码', status: 'completed', priority: 'high' },
      { content: '改实现', status: 'in_progress', priority: 'medium' },
      { content: '写测试', status: 'pending', priority: 'low' },
    ]);
    // 不能污染消息
    expect(result.messages).toBe(empty);
    expect(result.turnEnded).toBe(false);
  });

  it('每次都是全量快照，直接替换', () => {
    const first = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'plan',
      entries: [{ content: 'A', status: 'pending' }],
    });
    const second = applySessionUpdate(
      first.messages,
      first.toolCalls ?? noTools,
      {
        sessionUpdate: 'plan',
        entries: [{ content: 'B', status: 'in_progress' }],
      },
    );
    expect(second.plan).toHaveLength(1);
    expect(second.plan![0].content).toBe('B');
  });

  it('丢弃没有 content 的条目', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'plan',
      entries: [
        { content: '', status: 'pending' },
        { content: '有效', status: 'pending' },
      ],
    });
    expect(result.plan).toHaveLength(1);
  });

  it('缺 status 时按 pending 处理', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'plan',
      entries: [{ content: 'A' }],
    });
    expect(result.plan![0].status).toBe('pending');
  });

  it('entries 不是数组时给空清单', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'plan',
      entries: 'nope',
    });
    expect(result.plan).toEqual([]);
  });
});

describe('applySessionUpdate: usage_update', () => {
  it('归一用量字段', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'usage_update',
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      contextWindow: 1048576,
    });
    expect(result.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      contextWindow: 1048576,
    });
  });

  it('只给部分字段时不给不存在的键', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'usage_update',
      totalTokens: 5,
    });
    expect(result.usage).toEqual({ totalTokens: 5 });
    expect('inputTokens' in result.usage!).toBe(false);
  });

  it('完全空也返回对象，不崩', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'usage_update',
    });
    expect(result.usage).toEqual({});
  });
});

describe('applySessionUpdate: compaction_update', () => {
  it('归一压缩记录', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'compaction_update',
      kind: 'context_overflow',
      tokensSaved: 12000,
      beforeTokens: 90000,
      afterTokens: 78000,
    });
    expect(result.compaction).toEqual({
      status: 'completed',
      kind: 'context_overflow',
      tokensSaved: 12000,
      beforeTokens: 90000,
      afterTokens: 78000,
    });
  });

  it('缺 kind 时用 unknown，不静默丢整条', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'compaction_update',
    });
    expect(result.compaction).toEqual({ kind: 'unknown', status: 'completed' });
  });
});

describe('applySessionUpdate: current_mode_update', () => {
  it('取出 currentModeId', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan',
    });
    expect(result.currentModeId).toBe('plan');
  });

  it('缺字段时不返回，避免把模式清空', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'current_mode_update',
    });
    expect(result.currentModeId).toBeUndefined();
  });
});

describe('applySessionUpdate: session_info_update', () => {
  it('取标题与状态', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'session_info_update',
      title: '新标题',
      status: 'running',
    });
    expect(result.sessionInfo).toEqual({ title: '新标题', status: 'running' });
  });

  it('未知状态归一成 created', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'session_info_update',
      status: 'weird_state',
    });
    expect(result.sessionInfo!.status).toBe('created');
  });

  it('空标题不覆盖', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'session_info_update',
      title: '',
    });
    expect(result.sessionInfo!.title).toBeUndefined();
  });
});

describe('未识别的类型不破坏已有状态', () => {
  it('返回原样引用', () => {
    const result = applySessionUpdate(empty, noTools, {
      sessionUpdate: 'some_future_type',
    });
    expect(result.messages).toBe(empty);
    expect(result.toolCalls).toBe(noTools);
    expect(result.plan).toBeUndefined();
  });
});

/* ---------------- 渲染 ---------------- */

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(String(value));
      return;
    }
    if (Array.isArray(value)) value.forEach(walk);
  };
  for (const node of tree.root.findAllByType('Text' as never))
    walk(node.props.children);
  return out;
}

async function render(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

describe('PlanCard', () => {
  const entries: PlanEntry[] = [
    { content: '读代码', status: 'completed' },
    { content: '改实现', status: 'in_progress' },
    { content: '写测试', status: 'pending' },
  ];

  it('显示进度与全部条目', async () => {
    const tree = await render(<PlanCard entries={entries} />);
    // Progress 里的 "1/3" 由三个 Text 片段组成（1、/、3），比较时去掉分隔符
    const all = texts(tree).join('');
    expect(all).toContain('1/3');
    expect(all).toContain('读代码');
    expect(all).toContain('改实现');
    expect(all).toContain('写测试');
  });

  it('空清单不渲染', async () => {
    const tree = await render(<PlanCard entries={[]} />);
    expect(tree.toJSON()).toBeNull();
  });

  it('超过 8 条默认折叠，只显示前 3 条', async () => {
    const many: PlanEntry[] = Array.from({ length: 10 }, (_, i) => ({
      content: `任务 ${i}`,
      status: 'pending',
    }));
    const tree = await render(<PlanCard entries={many} />);
    const all = texts(tree).join('');
    expect(all).toContain('任务 0');
    expect(all).not.toContain('任务 9');
    expect(all).toContain('还有 7 项');
  });
});

describe('CompactionNotice', () => {
  it('压缩中只显示正在精简对话，不显示种类和 tokens', async () => {
    const tree = await render(
      <CompactionNotice
        compaction={{ kind: 'auto', status: 'in_progress', tokensSaved: 12000 }}
      />,
    );
    expect(texts(tree).join('')).toBe('正在精简对话...');
  });
  it.each([undefined, 'completed'] as const)(
    '历史记录或完成状态 %s 不显示',
    async status => {
      const tree = await render(
        <CompactionNotice
          compaction={{ kind: 'auto', status, tokensSaved: 12000 }}
        />,
      );
      expect(texts(tree)).toEqual([]);
    },
  );
  it('通知明确进行中才设置临时状态，完成通知可结束状态', () => {
    for (const status of ['in_progress', 'completed']) {
      expect(
        applySessionUpdate(empty, noTools, {
          sessionUpdate: 'compaction_update',
          status,
        }).compaction?.status,
      ).toBe(status);
    }
  });
});

describe('任务状态自动刷新', () => {
  it('一轮正常结束时把状态改成已完成，不等服务端通知', () => {
    /*
      实测：prompt 结束后服务端不再推 session/state，
      标题栏会一直停在「运行中」。
    */
    expect(statusAfterPrompt('end_turn')).toBe('idle');
    expect(statusAfterPrompt('max_tokens')).toBe('idle');
  });

  it('被取消的一轮是「已中断」', () => {
    expect(statusAfterPrompt('cancelled')).toBe('interrupted');
    expect(statusAfterPrompt('canceled')).toBe('interrupted');
  });

  it('出错的一轮是「出错」', () => {
    expect(statusAfterPrompt('error')).toBe('error');
    expect(statusAfterPrompt('refusal')).toBe('error');
  });

  it('未知的 stopReason 按结束处理，不留在运行中', () => {
    expect(statusAfterPrompt('something_new')).toBe('idle');
  });
});

describe('runtime 工具描述', () => {
  it('后续 rawInput 替换旧参数，description 随新参数更新且不重复插入消息', () => {
    const first = applySessionUpdate(
      [],
      {},
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        name: 'Bash',
        rawInput: { description: '加载工作流' },
      },
    );
    const next = applySessionUpdate(first.messages, first.toolCalls, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 't',
      rawInput: { description: '读取设计上下文', command: 'cat context' },
      status: 'completed',
    });
    expect(next.messages).toBe(first.messages);
    expect(next.toolCalls.t.description).toBe('读取设计上下文');
    expect(next.toolCalls.t.input).toEqual({
      description: '读取设计上下文',
      command: 'cat context',
    });
  });
  it('摘要只更新 runtime 指定的现有调用，保留其他字段及消息次序', () => {
    const calls = applySessionUpdate(
      [],
      {},
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        name: 'Read',
        rawInput: { path: 'a' },
      },
    ).toolCalls;
    const next = applyToolSummary(calls, {
      summary: '已读取设计上下文',
      toolCallIds: ['t', 'unknown', '__proto__', 'toString', 42],
    });
    expect(Object.keys(next)).toEqual(['t']);
    expect(next.t).toEqual({ ...calls.t, summary: '已读取设计上下文' });
    expect(calls.t.summary).toBeUndefined();
    expect(
      applyToolSummary(next, {
        summary: '已读取设计上下文',
        toolCallIds: ['t'],
      }),
    ).toBe(next);
    expect(applyToolSummary(next, { summary: ' ', toolCallIds: ['t'] })).toBe(
      next,
    );
  });
});
