/**
 * [INPUT]: 依赖 src/api/models 的 resolveEndpoint、src/session/normalize 的归一函数。
 * [OUTPUT]: 覆盖 T5（未知状态不冒充已完成）、T8（端点拼接）、T14（跨页消息去重）。
 * [POS]: 三条修复的回归；它们都属于「界面说了假话」或「同一条内容出现两次」。
 */

import {
  normalizeMessage,
  normalizeMessages,
  normalizeSessionSummary,
} from '../src/session/normalize';
import { resolveEndpoint } from '../src/api/models';
import { mergeMessages } from '../src/store/chat';
import type { ChatMessage } from '../src/types';

/* ---------------- T5 ---------------- */

describe('T5 未知状态不冒充已完成', () => {
  const base = {
    sessionId: 's1',
    cwd: '/repo',
    title: 'x',
    updatedAt: '2026-10-30T03:00:00.000Z',
    _meta: {},
  };

  it('列表归一里未知状态回落 created', () => {
    expect(
      normalizeSessionSummary({ ...base, _meta: { status: 'paused' } })?.status,
    ).toBe('created');
  });

  it('已知状态原样保留', () => {
    for (const status of ['created', 'running', 'idle', 'interrupted', 'error']) {
      expect(
        normalizeSessionSummary({ ...base, _meta: { status } })?.status,
      ).toBe(status);
    }
  });
});

/* ---------------- T8 ---------------- */

describe('T8 端点拼接与运行时一致', () => {
  it('anthropic 没写 /v1 时自动补上，再拼 /messages', () => {
    expect(resolveEndpoint('https://api.example.com', 'anthropic')).toEqual({
      method: 'POST',
      url: 'https://api.example.com/v1/messages',
    });
  });

  it('anthropic 已有 /v1 时不重复补', () => {
    expect(resolveEndpoint('https://api.example.com/v1', 'anthropic')).toEqual({
      method: 'POST',
      url: 'https://api.example.com/v1/messages',
    });
  });

  it('OpenAI Chat 不补 /v1 —— 这正是需要摆出来给用户看的原因', () => {
    // 不带版本段时同时给一条提示：官方地址必须带 /v1，界面要提醒
    expect(
      resolveEndpoint('https://api.openai.com', 'openai_chat_completions'),
    ).toEqual({
      method: 'POST',
      url: 'https://api.openai.com/chat/completions',
      warning: 'OpenAI 协议不会自动补 /v1，确认上游要求带版本号',
    });
    // 已经带 /v1 就不提示
    expect(
      resolveEndpoint('https://api.openai.com/v1', 'openai_chat_completions'),
    ).toEqual({
      method: 'POST',
      url: 'https://api.openai.com/v1/chat/completions',
    });
  });

  it('地址已含端点后缀时提示重复拼接', () => {
    const result = resolveEndpoint(
      'https://host/v1/chat/completions',
      'openai_chat_completions',
    );
    expect(result).toMatchObject({
      url: 'https://host/v1/chat/completions/chat/completions',
    });
    expect('warning' in (result ?? {})).toBe(true);
  });

  it('带代理前缀（/openai）时不提示缺版本号', () => {
    expect(
      resolveEndpoint('https://gw.example.com/openai', 'openai_chat_completions'),
    ).toEqual({ method: 'POST', url: 'https://gw.example.com/openai/chat/completions' });
  });

  it('OpenAI Responses 拼 /responses', () => {
    expect(resolveEndpoint('https://host/v1', 'openai_responses')).toEqual({
      method: 'POST',
      url: 'https://host/v1/responses',
    });
  });

  it('尾斜杠不影响结果', () => {
    expect(resolveEndpoint('https://host/v1///', 'anthropic')).toEqual({
      method: 'POST',
      url: 'https://host/v1/messages',
    });
  });

  it('空地址返回 null，不显示半成品', () => {
    expect(resolveEndpoint('', 'anthropic')).toBeNull();
    expect(resolveEndpoint('   ', 'anthropic')).toBeNull();
  });

  it('非法地址与非法协议给错误文案', () => {
    expect(resolveEndpoint('nope', 'anthropic')).toEqual({
      error: '地址格式不正确',
    });
    expect(resolveEndpoint('ftp://host', 'anthropic')).toEqual({
      error: '地址必须是 http(s)',
    });
  });
});

/* ---------------- T14 ---------------- */

describe('T14 同一消息跨页只出现一次', () => {
  /** 服务端没给 id 的一条消息（旧记录、或某些工具消息）。 */
  const withoutId = {
    role: 'assistant',
    at: 1_700_000_000_000,
    parts: [{ type: 'text', text: '同一段回答' }],
  };

  it('缺 id 的消息按内容造 id：两次归一模一样', () => {
    const first = normalizeMessage(withoutId, 'msg');
    const second = normalizeMessage({ ...withoutId }, 'msg');
    expect(first?.id).toBe(second?.id);
  });

  it('不同内容得到不同 id', () => {
    const a = normalizeMessage(withoutId, 'msg');
    const b = normalizeMessage(
      { ...withoutId, parts: [{ type: 'text', text: '另一段' }] },
      'msg',
    );
    expect(a?.id).not.toBe(b?.id);
  });

  it('首页与增量页重叠的同一条消息，合并后只剩一条', () => {
    // 首页两条：带 id 的一条 + 无 id 的一条
    const page1 = normalizeMessages([
      { id: 'u1', role: 'user', at: 1_699_999_000_000, parts: [{ type: 'text', text: '问' }] },
      withoutId,
    ]);
    // 增量页从中间开始，又把这无 id 的一条带回来了（服务端重读起点附近）
    const page2 = normalizeMessages([withoutId]);

    const merged = mergeMessages(page1, page2);
    expect(merged).toHaveLength(2);
    expect(merged.filter(item => item.role === 'assistant')).toHaveLength(1);
  });

  it('同一页里出现的重复内容也合并成一条', () => {
    const messages = normalizeMessages([withoutId, withoutId]);
    expect(mergeMessages([], messages)).toHaveLength(1);
  });

  it('带 id 的消息仍以服务端 id 为准，不受指纹影响', () => {
    const withId = normalizeMessage({ ...withoutId, id: 'srv-1' }, 'msg');
    expect(withId?.id).toBe('srv-1');
  });
});

/* ---------------- T25 ---------------- */

describe('T25 本地流式副本被定稿消息取代', () => {
  const AT = 1_700_000_000_000;

  function local(
    role: 'user' | 'assistant',
    text: string,
    at: number,
    extra: Partial<ChatMessage> = {},
  ): ChatMessage {
    return {
      id: `local-${role}-1`,
      role,
      at,
      parts: [{ type: 'text', text }],
      streaming: true,
      ...extra,
    };
  }

  it('助手：实时片段与历史定稿只留一条，保留服务端 id', () => {
    const streamed = local('assistant', '已记录 T24', AT + 5_000);
    const settled: ChatMessage = {
      id: 'srv-9',
      role: 'assistant',
      at: AT,
      parts: [{ type: 'text', text: '已记录 T24' }],
      endedAt: AT + 20_000,
    };
    const merged = mergeMessages([streamed], [settled]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('srv-9');
  });

  it('助手：定稿是流式片段的延长（末尾多一句）也认成同一条', () => {
    const streamed = local('assistant', '已记录 T24…', AT);
    const settled: ChatMessage = {
      id: 'srv-9',
      role: 'assistant',
      at: AT,
      parts: [{ type: 'text', text: '已记录 T24，待办共 14 条' }],
    };
    const merged = mergeMessages([streamed], [settled]);
    // 省略号是界面加的，去掉后与原句对不上；但定稿以「已记录 T24」开头仍算同一条
    expect(merged).toHaveLength(1);
  });

  it('工具调用 id 相同即认成同一条，不看正文', () => {
    const streamed: ChatMessage = {
      id: 'local-assistant-2',
      role: 'assistant',
      at: AT,
      parts: [{ type: 'tool_call', toolCallId: 'call-7' }],
      streaming: true,
    };
    const settled: ChatMessage = {
      id: 'srv-10',
      role: 'assistant',
      at: AT,
      parts: [
        { type: 'tool_call', toolCallId: 'call-7' },
        { type: 'text', text: '改完了' },
      ],
    };
    expect(mergeMessages([streamed], [settled])).toHaveLength(1);
  });

  it('用户：同一条消息的实时与定稿合并', () => {
    const streamed = local('user', '继续', AT + 1_000);
    const settled: ChatMessage = {
      id: 'srv-8',
      role: 'user',
      at: AT,
      parts: [{ type: 'text', text: '继续' }],
    };
    expect(mergeMessages([streamed], [settled])).toHaveLength(1);
  });

  it('用户：隔了很久再发同一句不会被当成上一轮的副本', () => {
    const old = local('user', '继续', AT - 10 * 60_000);
    const now = local('user', '继续', AT);
    const settled: ChatMessage = {
      id: 'srv-8',
      role: 'user',
      at: AT - 10 * 60_000,
      parts: [{ type: 'text', text: '继续' }],
    };
    const merged = mergeMessages([old, now], [settled]);
    // 上一轮的本地副本没了，这一轮的必须留着
    expect(merged.map(item => item.id)).toEqual(['srv-8', 'local-user-1']);
  });

  it('没有定稿版本时本地副本保留：流式阶段不能自己消失', () => {
    const streamed = local('assistant', '正在写', AT);
    expect(mergeMessages([streamed], [])).toHaveLength(1);
  });

  it('定稿还在流式中时不算取代', () => {
    const streamed = local('assistant', '正在写', AT);
    const partial: ChatMessage = {
      id: 'srv-11',
      role: 'assistant',
      at: AT,
      parts: [{ type: 'text', text: '正在写' }],
      streaming: true,
    };
    expect(mergeMessages([streamed], [partial])).toHaveLength(2);
  });
});
