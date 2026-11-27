/**
 * [INPUT]: 依赖 src/session/normalize 与 IMPLEMENTATION-NOTES 4.5 的实测历史样本。
 * [OUTPUT]: 覆盖 parts 映射、毫秒时间、未知 type 丢弃、toolCalls 关联与列表归一。
 * [POS]: M5 协议回归；样本形状取自真实 read/session 响应，含断点续跑与异常字段。
 * [PROTOCOL]: 时间字段实测是毫秒数字，不是 ISO 字符串。
 */

import {
  normalizeHistory,
  normalizeMessage,
  normalizeMessageTimings,
  normalizeMessages,
  normalizeModes,
  normalizePart,
  normalizeSessionList,
  normalizeSessionSummary,
  normalizeToolCall,
  normalizeToolCalls,
} from '../src/session/normalize';

it('工具自己的开始结束时间独立归一，旧记录或无效时间不编造时间戳', () => {
  expect(normalizeToolCall('timed', { startedAt: 10000, endedAt: 12000 })).toMatchObject({ startedAt: 10000, endedAt: 12000 });
  for (const startedAt of [undefined, 0, -1, NaN, 'invalid']) {
    expect(normalizeToolCall('legacy', { startedAt }).startedAt).toBeUndefined();
  }
});

it('内层调用的父 id 原样保留，普通调用不编造父级', () => {
  expect(
    normalizeToolCall('child', { parentToolCallId: 'exec' }).parentToolCallId,
  ).toBe('exec');
  expect(normalizeToolCall('top', {}).parentToolCallId).toBeUndefined();
  expect(
    normalizeToolCall('blank', { parentToolCallId: '' }).parentToolCallId,
  ).toBeUndefined();
});

it('轮次结束补发的消息用时只保留有效条目，并保证结束不早于开始', () => {
  expect(
    normalizeMessageTimings([
      { id: 'a1', startedAt: 1000, endedAt: 5000 },
      { id: 'clamped', startedAt: 9000, endedAt: 8000 },
      { id: 'bad', startedAt: -1, endedAt: 5000 },
      { startedAt: 1, endedAt: 2 },
      'invalid',
    ]),
  ).toEqual([
    { id: 'a1', startedAt: 1000, endedAt: 5000 },
    { id: 'clamped', startedAt: 9000, endedAt: 9000 },
  ]);
  expect(normalizeMessageTimings(undefined)).toEqual([]);
});

/* ---------------- 实测样片（IMPLEMENTATION-NOTES 4.5） ---------------- */

const SESSION = {
  id: '8536ba0b-9f69-424d-a62f-0289b1ae4bf7',
  cwd: 'C:\\Users\\liferay\\AppData\\Roaming\\MonkeyAI\\profiles\\877e85d6',
  title: 'New conversation',
  mode: 'auto',
  status: 'idle',
};

/** 一轮完整对话：用户文本 + 助手文本、思考、工具调用、文件、压缩、错误。 */
const HISTORY = {
  eventSeq: 85,
  olderCursor: null,
  newerCursor: null,
  session: SESSION,
  toolCalls: {
    'call-1': {
      toolCallId: 'call-1',
      title: 'fdisk -l',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'fdisk -l' },
      rawOutput: 'Disk /dev/sda',
    },
  },
  messages: [
    {
      id: 'u-turn-1',
      queueMessageId: '813a61f7-1111-2222-3333-444455556666',
      role: 'user',
      at: 1792941261487,
      parts: [{ type: 'text', text: 'hello' }],
    },
    {
      id: 'a-turn-1',
      role: 'assistant',
      at: 1792941262585,
      startedAt: 1792941261487,
      endedAt: 1792941262629,
      parts: [
        { type: 'thought', text: '先看磁盘' },
        { type: 'text', text: 'Hello! 有什么我可以帮你的吗？' },
        { type: 'tool_call', toolCallId: 'call-1' },
      ],
    },
  ],
};

describe('parts 映射', () => {
  it('text / thought 保留原文', () => {
    expect(normalizePart({ type: 'text', text: 'a' })).toEqual({
      type: 'text',
      text: 'a',
    });
    expect(normalizePart({ type: 'thought', text: 'b' })).toEqual({
      type: 'thought',
      text: 'b',
    });
  });

  it('tool_call 只保留 id，详情在 toolCalls 里', () => {
    expect(normalizePart({ type: 'tool_call', toolCallId: 'call-1' })).toEqual({
      type: 'tool_call',
      toolCallId: 'call-1',
    });
    // 没有 id 的工具 part 无法关联详情，丢弃
    expect(normalizePart({ type: 'tool_call' })).toBeNull();
  });

  it('history_notice 与桌面端一致：不渲染成对话正文', () => {
    expect(
      normalizePart({
        type: 'history_notice',
        text: '部分旧思考未发送，对话和已保存的工具结果仍保留。',
      }),
    ).toBeNull();
  });

  it('file / compaction / error 按各自字段归一', () => {
    expect(
      normalizePart({ type: 'file', name: 'a.png', uri: 'file:///a.png' }),
    ).toEqual({
      type: 'file',
      name: 'a.png',
      uri: 'file:///a.png',
    });
    expect(
      normalizePart({ type: 'compaction', kind: 'auto', tokensSaved: 1200 }),
    ).toEqual({
      type: 'compaction',
      kind: 'auto',
      tokensSaved: 1200,
    });
    expect(normalizePart({ type: 'error', reason: 'model_error' })).toEqual({
      type: 'error',
      reason: 'model_error',
    });
  });

  it('canvas_node 降级成一行文件占位，不新增类型', () => {
    expect(
      normalizePart({ type: 'canvas_node', title: '画板', canvasNodeId: 'n1' }),
    ).toEqual({
      type: 'file',
      name: '画板',
      uri: 'n1',
    });
  });

  it('未知 type 丢弃', () => {
    expect(normalizePart({ type: 'mystery', text: 'x' })).toBeNull();
    expect(normalizePart({ type: undefined })).toBeNull();
    expect(normalizePart('not-an-object')).toBeNull();
  });

  it('空文本的 text part 丢弃，避免渲染空白段', () => {
    expect(normalizePart({ type: 'text', text: '' })).toBeNull();
  });
});

describe('毫秒时间', () => {
  it('at / startedAt / endedAt 按数字原样保留', () => {
    const message = normalizeMessage(HISTORY.messages[1]);
    expect(message?.at).toBe(1792941262585);
    expect(message?.startedAt).toBe(1792941261487);
    expect(message?.endedAt).toBe(1792941262629);
  });

  it('at 缺失时用 startedAt 兜底', () => {
    const message = normalizeMessage({
      id: 'a',
      role: 'assistant',
      startedAt: 1792941261487,
      parts: [],
    });
    expect(message?.at).toBe(1792941261487);
    // 没给 endedAt 就不设字段，不出现 0
    expect(message?.endedAt).toBeUndefined();
  });

  it('ISO 字符串也能解析（防御性，实测不下发）', () => {
    const message = normalizeMessage({
      id: 'a',
      role: 'user',
      at: '2026-10-25T15:14:21.487Z',
      parts: [],
    });
    expect(message?.at).toBe(Date.parse('2026-10-25T15:14:21.487Z'));
  });
});

describe('toolCalls 关联', () => {
  it('按 id 索引并补齐 title / name / input / output', () => {
    const calls = normalizeToolCalls(HISTORY.toolCalls);
    expect(Object.keys(calls)).toEqual(['call-1']);
    const detail = calls['call-1'];
    expect(detail.id).toBe('call-1');
    expect(detail.title).toBe('fdisk -l');
    expect(detail.name).toBe('fdisk -l');
    expect(detail.kind).toBe('execute');
    expect(detail.status).toBe('completed');
    expect(detail.input).toEqual({ command: 'fdisk -l' });
    expect(detail.output).toBe('Disk /dev/sda');
  });

  it('cancelled / error 归一成 failed', () => {
    expect(normalizeToolCall('x', { status: 'cancelled' }).status).toBe(
      'failed',
    );
    expect(normalizeToolCall('x', { status: 'error' }).isError).toBe(true);
  });

  it('缺失字段时给安全默认值', () => {
    const detail = normalizeToolCall('only-id', undefined);
    expect(detail.name).toBe('only-id');
    expect(detail.title).toBe('only-id');
    expect(detail.kind).toBe('other');
  });

  it('数组形态的 toolCalls 也接受', () => {
    const calls = normalizeToolCalls([{ id: 'a', name: 'read' }]);
    expect(calls.a.name).toBe('read');
  });
});

describe('历史页归一', () => {
  it('消息顺序与 toolCalls 保持一致', () => {
    const page = normalizeHistory(HISTORY);
    expect(page.messages.map(message => message.id)).toEqual([
      'u-turn-1',
      'a-turn-1',
    ]);
    expect(page.messages[1].parts[2]).toEqual({
      type: 'tool_call',
      toolCallId: 'call-1',
    });
    expect(page.toolCalls['call-1']).toBeDefined();
    expect(page.olderCursor).toBeNull();
    expect(page.eventSeq).toBe(85);
  });

  it('olderCursor 原样透传，用于上拉翻页', () => {
    const page = normalizeHistory({ ...HISTORY, olderCursor: 'cursor-2' });
    expect(page.olderCursor).toBe('cursor-2');
  });

  it('未知 part 丢弃但消息仍保留', () => {
    const page = normalizeHistory({
      messages: [
        {
          id: 'a',
          role: 'assistant',
          at: 1,
          parts: [{ type: 'mystery' }, { type: 'text', text: '保留' }],
        },
      ],
    });
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0].parts).toEqual([{ type: 'text', text: '保留' }]);
  });

  it('缺失 id 的消息按下标兜底，互不覆盖', () => {
    const messages = normalizeMessages([
      { role: 'user', at: 1, parts: [] },
      { role: 'assistant', at: 2, parts: [] },
    ]);
    expect(messages[0].id).not.toBe(messages[1].id);
  });

  it('形状完全不对时返回空页，不抛错', () => {
    expect(normalizeHistory(null)).toEqual({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    });
    expect(normalizeHistory({ messages: 'oops' }).messages).toEqual([]);
  });

  it('解析两端游标：older 往回、newer 往后', () => {
    const page = normalizeHistory({
      messages: [],
      olderCursor: 'back',
      newerCursor: 'forward',
    });
    expect(page.olderCursor).toBe('back');
    expect(page.newerCursor).toBe('forward');
  });

  it('空字符串游标按缺失处理', () => {
    const page = normalizeHistory({
      messages: [],
      olderCursor: '',
      newerCursor: '',
    });
    expect(page.olderCursor).toBeNull();
    expect(page.newerCursor).toBeNull();
  });
});

describe('会话列表归一', () => {
  const sample = {
    sessionId: '8536ba0b-9f69-424d-a62f-0289b1ae4bf7',
    cwd: 'C:\\Users\\liferay\\AppData\\Roaming\\MonkeyAI',
    title: 'New conversation',
    updatedAt: '2026-10-25T15:14:30.823Z',
    _meta: {
      status: 'idle',
      createdAt: '2026-10-25T15:14:21.407Z',
      titleSource: 'agent',
      isDefaultWorkspace: true,
    },
  };

  it('状态、标题来源、默认工作区从 _meta 取', () => {
    const summary = normalizeSessionSummary(sample);
    expect(summary).toEqual({
      sessionId: sample.sessionId,
      title: 'New conversation',
      cwd: sample.cwd,
      updatedAt: '2026-10-25T15:14:30.823Z',
      status: 'idle',
      isDefaultWorkspace: true,
      titleSource: 'agent',
    });
  });

  it('顶层 { sessions: [...] } 解包，缺 sessionId 的条目丢弃', () => {
    const list = normalizeSessionList({
      sessions: [sample, { cwd: 'x', title: 'no id' }],
    });
    expect(list).toHaveLength(1);
    expect(list[0].sessionId).toBe(sample.sessionId);
  });

  it('running 状态与 title 为 null 都能处理', () => {
    const summary = normalizeSessionSummary({
      ...sample,
      title: null,
      _meta: { ...sample._meta, status: 'running' },
    });
    expect(summary?.status).toBe('running');
    expect(summary?.title).toBeNull();
  });

  it('未知状态回落 created，不冒充已完成', () => {
    // idle 在界面上的文案是「已完成」：把不认识的状态说成已完成会骗人
    expect(
      normalizeSessionSummary({ ...sample, _meta: { status: 'weird' } })
        ?.status,
    ).toBe('created');
  });

  it('待确认与后台子代理从 _meta 透出，旧端缺失时不伪造', () => {
    const summary = normalizeSessionSummary({
      ...sample,
      _meta: {
        ...sample._meta,
        pendingInteraction: 'permission',
        agentsRunning: true,
      },
    });
    expect(summary?.pendingInteraction).toBe('permission');
    expect(summary?.agentsRunning).toBe(true);

    // 旧运行时不给这两个字段：不能因为缺失就按「可能在等」处理，否则
    // 每条老任务都会挂一颗假问号。
    expect(normalizeSessionSummary(sample)?.pendingInteraction).toBeUndefined();
    expect(normalizeSessionSummary(sample)?.agentsRunning).toBeUndefined();
  });

  it('未知的待确认种类忽略', () => {
    expect(
      normalizeSessionSummary({
        ...sample,
        _meta: { ...sample._meta, pendingInteraction: 'something-else' },
      })?.pendingInteraction,
    ).toBeUndefined();
  });

  it('子会话的 parent 从 _meta 透出，列表据此筛掉它', () => {
    const summary = normalizeSessionSummary({
      ...sample,
      _meta: {
        ...sample._meta,
        parent: { sessionId: 'parent-1', toolCallId: 'call-9' },
      },
    });
    expect(summary?.parent).toEqual({
      sessionId: 'parent-1',
      toolCallId: 'call-9',
    });
  });

  it('parent 缺 sessionId 或形状不对时按独立任务处理', () => {
    // 半截 parent 会把一条正常任务从列表里藏掉，宁可当成独立任务
    expect(normalizeSessionSummary(sample)?.parent).toBeUndefined();
    expect(
      normalizeSessionSummary({
        ...sample,
        _meta: { ...sample._meta, parent: { toolCallId: 'call-9' } },
      })?.parent,
    ).toBeUndefined();
    expect(
      normalizeSessionSummary({
        ...sample,
        _meta: { ...sample._meta, parent: 'oops' },
      })?.parent,
    ).toBeUndefined();
  });
});

describe('权限模式归一', () => {
  it('session/load 的 modes 原样取出', () => {
    const modes = normalizeModes({
      modes: {
        currentModeId: 'auto',
        availableModes: [
          { id: 'auto', name: '自动', description: '普通操作自动放行' },
          { id: 'plan', name: '只读' },
        ],
      },
      _meta: { eventSeq: 85, history: { transport: 'http' } },
    });
    expect(modes.currentModeId).toBe('auto');
    expect(modes.availableModes.map(mode => mode.id)).toEqual(['auto', 'plan']);
    expect(modes.availableModes[1].description).toBeUndefined();
  });

  it('缺失时给空集合，界面不崩', () => {
    expect(normalizeModes(null)).toEqual({
      currentModeId: '',
      availableModes: [],
    });
  });
});

it('保留历史工具摘要及参数 description，空值不伪造描述', () => {
  expect(
    normalizeToolCall('tool-1', {
      name: 'ExecuteCode',
      rawInput: { description: '加载画布工作流技能', code: '...' },
      summary: '已选海报路由并读取设计上下文',
    }),
  ).toMatchObject({
    description: '加载画布工作流技能',
    summary: '已选海报路由并读取设计上下文',
  });
  expect(
    normalizeToolCall('tool-2', { _meta: { summary: '查阅广州塔资料' } })
      .summary,
  ).toBe('查阅广州塔资料');
  expect(
    normalizeToolCall('tool-3', { summary: ' ', input: { description: 3 } })
      .summary,
  ).toBeUndefined();
});
