/**
 * [INPUT]: 依赖 src/session/writer 与假的 AcpClient。
 * [OUTPUT]: 验证发送/新建/取消/应答的参数形状、幂等键与错误传播。
 * [POS]: 会话写操作的协议回归；参数错一个字段服务端就会拒绝。
 * [PROTOCOL]: 远程写操作必须带 _meta.operationId，见调研文档 §8.10。
 */

import { SessionWriter } from '../src/session/writer';
import type { AcpClient } from '../src/services';
import type { PermissionRequest, QuestionRequest } from '../src/types';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function fakeClient(
  response: unknown = {},
  failure?: Error,
): { client: AcpClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: jest.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (failure) throw failure;
      return response;
    }),
  } as unknown as AcpClient;
  return { client, calls };
}

describe('SessionWriter.prompt', () => {
  it('发送纯文本，带 _meta.operationId', async () => {
    const { client, calls } = fakeClient({ stopReason: 'end_turn' });
    const writer = new SessionWriter({ client });
    const result = await writer.prompt('s1', '你好');

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('session/prompt');
    expect(calls[0].params.sessionId).toBe('s1');
    expect(calls[0].params.prompt).toEqual([{ type: 'text', text: '你好' }]);
    const meta = calls[0].params._meta as { operationId: string };
    expect(meta.operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(result.stopReason).toBe('end_turn');
  });

  it('两次发送用不同的 operationId', async () => {
    const { client, calls } = fakeClient({ stopReason: 'end_turn' });
    const writer = new SessionWriter({ client });
    await writer.prompt('s1', 'a');
    await writer.prompt('s1', 'b');
    const [first, second] = calls.map(
      c => (c.params._meta as { operationId: string }).operationId,
    );
    expect(first).not.toBe(second);
  });

  it('归一 usage', async () => {
    const { client } = fakeClient({
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    });
    const writer = new SessionWriter({ client });
    const result = await writer.prompt('s1', 'x');
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      totalTokens: 12,
    });
  });

  it('响应缺 stopReason 时回落到 unknown', async () => {
    const { client } = fakeClient({});
    const writer = new SessionWriter({ client });
    await expect(writer.prompt('s1', 'x')).resolves.toMatchObject({
      stopReason: 'unknown',
    });
  });

  it('请求失败向上抛', async () => {
    const { client } = fakeClient({}, new Error('session is busy'));
    const writer = new SessionWriter({ client });
    await expect(writer.prompt('s1', 'x')).rejects.toThrow('session is busy');
  });
});

describe('SessionWriter.create', () => {
  it('cwd 默认空串，带 operationId', async () => {
    const { client, calls } = fakeClient({
      sessionId: 'new-1',
      _meta: { cwd: '/tmp/x', contextWindow: 1000 },
    });
    const writer = new SessionWriter({ client });
    const result = await writer.create();

    expect(calls[0].method).toBe('session/new');
    expect(calls[0].params.cwd).toBe('');
    expect(
      (calls[0].params._meta as { operationId: string }).operationId,
    ).toBeTruthy();
    expect(result).toEqual({
      sessionId: 'new-1',
      cwd: '/tmp/x',
      contextWindow: 1000,
    });
  });

  it('可以复用调用方给的 operationId（重试不建重复会话）', async () => {
    const { client, calls } = fakeClient({ sessionId: 's', _meta: {} });
    const writer = new SessionWriter({ client });
    const opId = '11111111-2222-4333-8444-555555555555';
    await writer.create({ operationId: opId });
    expect((calls[0].params._meta as { operationId: string }).operationId).toBe(
      opId,
    );
  });

  it('传 model 与 mode', async () => {
    const { client, calls } = fakeClient({ sessionId: 's', _meta: {} });
    const writer = new SessionWriter({ client });
    await writer.create({ model: 'm1', mode: 'plan' });
    const meta = calls[0].params._meta as Record<string, unknown>;
    expect(meta.model).toBe('m1');
    expect(meta.mode).toBe('plan');
  });

  it('响应缺 sessionId 时报错', async () => {
    const { client } = fakeClient({});
    const writer = new SessionWriter({ client });
    await expect(writer.create()).rejects.toThrow('未返回 sessionId');
  });
});

describe('SessionWriter.cancel', () => {
  it('带 operationId 与 executionId', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });
    await writer.cancel('s1', 'exec-9');

    expect(calls[0].method).toBe('session/cancel');
    expect(calls[0].params.sessionId).toBe('s1');
    const meta = calls[0].params._meta as {
      operationId: string;
      executionId: string;
    };
    expect(meta.executionId).toBe('exec-9');
    expect(meta.operationId).toBeTruthy();
  });

  /*
    执行标识只能从状态通知里拿到：通知晚到或对端是旧引擎时它是空的。
    这时必须仍然发一次取消——静默不发就是「点了停止没反应」。
  */
  it('没有执行标识时也发取消，只是不带 executionId', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });
    await writer.cancel('s1', null);

    expect(calls[0].method).toBe('session/cancel');
    expect(calls[0].params.sessionId).toBe('s1');
    const meta = calls[0].params._meta as {
      operationId: string;
      executionId?: string;
    };
    expect(meta.executionId).toBeUndefined();
    expect(meta.operationId).toBeTruthy();
  });
});

describe('SessionWriter.answerPermission', () => {
  const request: PermissionRequest = {
    rpcId: 7,
    sessionId: 's1',
    requestId: 'req-1',
    interactionVersion: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    toolCall: { toolCallId: 'tc-1', title: '写文件' },
    options: [
      { optionId: 'once', name: '仅本次', kind: 'allow_once' },
      { optionId: 'never', name: '拒绝', kind: 'reject_once' },
    ],
  };

  it('answerId 与 operationId 相同（服务端按它去重）', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });
    await writer.answerPermission(request, 'once');

    expect(calls[0].method).toBe('_monkeyai/session/interaction/answer');
    const params = calls[0].params as {
      answerId: string;
      _meta: { operationId: string };
      response: { outcome: string; optionId: string };
    };
    expect(params.answerId).toBe(params._meta.operationId);
    expect(params.response).toEqual({ outcome: 'selected', optionId: 'once' });
  });

  it('带上会话、请求与交互版本', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });
    await writer.answerPermission(request, 'never');
    const params = calls[0].params;
    expect(params.sessionId).toBe('s1');
    expect(params.requestId).toBe('req-1');
    expect(params.interactionVersion).toBe(request.interactionVersion);
  });
});

describe('SessionWriter.answerQuestion', () => {
  const request: QuestionRequest = {
    rpcId: 8,
    sessionId: 's1',
    requestId: 'req-2',
    interactionVersion: '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
    questions: [
      {
        header: '范围',
        question: '要改哪些文件？',
        options: [{ label: '全部' }, { label: '仅当前' }],
        multiSelect: false,
      },
    ],
  };

  it('提交 answers 数组', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });
    await writer.answerQuestion(request, [
      { header: '范围', question: '要改哪些文件？', selected: ['全部'] },
    ]);

    const params = calls[0].params as {
      response: { answers: unknown[] };
      answerId: string;
      _meta: { operationId: string };
    };
    expect(params.response.answers).toEqual([
      { header: '范围', question: '要改哪些文件？', selected: ['全部'] },
    ]);
    expect(params.answerId).toBe(params._meta.operationId);
  });
});

describe('SessionWriter.queueAdd', () => {
  it('带附件走队列，并要求空闲时立即发送', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.queueAdd('s1', '看一下这个文件', [
      { uploadId: '6f1c2b9e-2f3a-4c5d-8e9f-0a1b2c3d4e5f', name: 'a.txt' },
    ]);

    expect(calls[0].method).toBe('_monkeyai/session/queue');
    const params = calls[0].params as {
      sessionId: string;
      action: string;
      id: string;
      text: string;
      sendIfIdle: boolean;
      attachments: unknown[];
      _meta: { operationId: string };
    };
    expect(params.sessionId).toBe('s1');
    expect(params.action).toBe('add');
    expect(params.text).toBe('看一下这个文件');
    expect(params.sendIfIdle).toBe(true);
    expect(params.attachments).toEqual([
      { uploadId: '6f1c2b9e-2f3a-4c5d-8e9f-0a1b2c3d4e5f', name: 'a.txt' },
    ]);
    // 消息 id 与幂等键都必须是 UUID，服务端按它们去重
    expect(params.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(params._meta.operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('没有附件时不发 attachments 字段', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.queueAdd('s1', 'hi', []);

    expect('attachments' in calls[0].params).toBe(false);
  });
});

describe('SessionWriter 队列增删改', () => {
  /*
    运行时只对 add / sendNow 记录持久操作；remove / move 带 operationId
    会直接回 unsupported_operation，界面看着删了、服务端没动。
    这几条用例就是在钉这个边界。
  */
  it('remove 不带 operationId', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.queueRemove('s1', 'q1');

    expect(calls[0]).toEqual({
      method: '_monkeyai/session/queue',
      params: { sessionId: 's1', action: 'remove', id: 'q1' },
    });
  });

  it('move 带 beforeId，队尾用 null，同样不带 operationId', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.queueMove('s1', 'q2', 'q1');
    await writer.queueMove('s1', 'q2', null);

    expect(calls[0]).toEqual({
      method: '_monkeyai/session/queue',
      params: { sessionId: 's1', action: 'move', id: 'q2', beforeId: 'q1' },
    });
    expect(calls[1].params).toEqual({
      sessionId: 's1',
      action: 'move',
      id: 'q2',
      beforeId: null,
    });
  });

  it('sendNow 只带 id', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.queueSendNow('s1', 'q3');

    expect(calls[0]).toEqual({
      method: '_monkeyai/session/queue',
      params: { sessionId: 's1', action: 'sendNow', id: 'q3' },
    });
  });

  it('取消准备用 preparationId，不与 executionId 同时出现', async () => {
    const { client, calls } = fakeClient({});
    const writer = new SessionWriter({ client });

    await writer.cancelPreparation('s1', 'prep-1');

    expect(calls[0].method).toBe('session/cancel');
    const meta = (calls[0].params as { _meta: Record<string, unknown> })._meta;
    expect(meta.preparationId).toBe('prep-1');
    expect(meta).not.toHaveProperty('executionId');
    expect(meta.operationId).toEqual(expect.any(String));
  });
});

describe('SessionWriter.rename', () => {
  it('与桌面端共用 rename 方法；提交去空白的标题并保留来源', async () => {
    const { client, calls } = fakeClient({
      title: '新标题',
      titleSource: 'user',
    });
    const writer = new SessionWriter({ client });
    expect(await writer.rename('s1', '  新标题  ')).toEqual({
      title: '新标题',
      titleSource: 'user',
    });
    expect(calls[0]).toEqual({
      method: '_monkeyai/session/rename',
      params: {
        sessionId: 's1',
        title: '新标题',
        _meta: { operationId: expect.any(String) },
      },
    });
  });
  it('空字符串恢复自动标题；超长与无效返回不能当成保存成功', async () => {
    const { client, calls } = fakeClient({
      title: '自动标题',
      titleSource: 'auto',
    });
    const writer = new SessionWriter({ client });
    await writer.rename('s1', '');
    expect(calls[0].params.title).toBe('');
    await expect(writer.rename('s1', 'a'.repeat(121))).rejects.toThrow();
    expect(calls).toHaveLength(1);
    await expect(
      new SessionWriter({ client: fakeClient({}).client }).rename('s1', '名称'),
    ).rejects.toThrow();
  });
});
