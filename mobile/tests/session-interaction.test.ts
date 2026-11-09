/**
 * [INPUT]: 依赖 src/session/interaction 与假的 AcpClient。
 * [OUTPUT]: 验证审批/提问归一、会话过滤与兜底 cancelled 应答。
 * [POS]: 审批桥回归；漏应答会让整轮永久挂住，这是最难查的故障。
 * [PROTOCOL]: 服务端请求必须应答，见调研文档 §8.7 / §4.8。
 */

import {
  InteractionBridge,
  normalizePermission,
  normalizeQuestion,
  parseInteractionRef,
} from '../src/session/interaction';
import type { AcpClient } from '../src/services';

function fakeClient(): {
  client: AcpClient;
  emit(method: string, params: unknown, rpcId: number | string): void;
  responded: { rpcId: number | string; result: unknown }[];
} {
  let handler:
    | ((method: string, params: unknown, rpcId: number | string) => void)
    | null = null;
  const responded: { rpcId: number | string; result: unknown }[] = [];

  const client = {
    onServerRequest: (fn: typeof handler) => {
      handler = fn;
      return () => {
        handler = null;
      };
    },
    respond: (rpcId: number | string, result: unknown) => {
      responded.push({ rpcId, result });
    },
    cancelServerRequest: (rpcId: number | string) => {
      responded.push({ rpcId, result: { outcome: { outcome: 'cancelled' } } });
    },
  } as unknown as AcpClient;

  return {
    client,
    emit: (method, params, rpcId) => handler?.(method, params, rpcId),
    responded,
  };
}

describe('normalizePermission', () => {
  const params = {
    sessionId: 's1',
    toolCall: { toolCallId: 'tc-1', title: '写 README' },
    options: [
      { optionId: 'allow', name: '允许', kind: 'allow_once' },
      { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
    ],
    _meta: {
      requestId: 'req-1',
      interactionVersion: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    },
  };

  it('归一基础字段', () => {
    const value = normalizePermission(params, 7);
    expect(value).not.toBeNull();
    expect(value!.sessionId).toBe('s1');
    expect(value!.requestId).toBe('req-1');
    expect(value!.rpcId).toBe(7);
    expect(value!.toolCall).toEqual({ toolCallId: 'tc-1', title: '写 README' });
    expect(value!.options.map(o => o.optionId)).toEqual(['allow', 'deny']);
  });

  it('缺少 toolCall 时返回 null', () => {
    expect(
      normalizePermission({ ...params, toolCall: undefined }, 1),
    ).toBeNull();
  });

  it('options 为空时返回 null（界面无从选择）', () => {
    expect(normalizePermission({ ...params, options: [] }, 1)).toBeNull();
  });

  it('丢弃未知 kind 的选项', () => {
    const value = normalizePermission(
      {
        ...params,
        options: [
          { optionId: 'a', name: 'A', kind: 'allow_once' },
          { optionId: 'b', name: 'B', kind: 'weird' },
        ],
      },
      1,
    );
    expect(value!.options).toHaveLength(1);
  });

  it('缺 _meta 时用 rpcId 兜底 interactionVersion', () => {
    const value = normalizePermission(
      { ...params, _meta: { requestId: 'req-1' } },
      42,
    );
    expect(value!.interactionVersion).toBe('42');
  });
});

describe('normalizeQuestion', () => {
  const params = {
    sessionId: 's1',
    questions: [
      {
        header: '范围',
        question: '要改哪些？',
        options: [{ label: '全部' }, { label: '仅当前', description: '更安全' }],
        multiSelect: false,
      },
    ],
    _meta: {
      requestId: 'req-2',
      interactionVersion: '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
    },
  };

  it('归一问题与选项', () => {
    const value = normalizeQuestion(params, 9);
    expect(value!.questions).toHaveLength(1);
    expect(value!.questions[0].question).toBe('要改哪些？');
    expect(value!.questions[0].options).toEqual([
      { label: '全部' },
      { label: '仅当前', description: '更安全' },
    ]);
  });

  it('questions 为空时返回 null', () => {
    expect(normalizeQuestion({ ...params, questions: [] }, 1)).toBeNull();
  });

  it('丢弃缺少 problem 文案的条目', () => {
    const value = normalizeQuestion(
      { ...params, questions: [{ header: 'x', options: [] }] },
      1,
    );
    expect(value).toBeNull();
  });
});

describe('parseInteractionRef', () => {
  it('只带引用时解析出请求身份', () => {
    const ref = parseInteractionRef(
      {
        deliveryId: 'd-1',
        interactionVersion: 'v-1',
        kind: 'question',
        requestId: 'r-1',
        sessionId: 's-1',
      },
      7,
    );
    expect(ref).toEqual({
      sessionId: 's-1',
      requestId: 'r-1',
      interactionVersion: 'v-1',
      deliveryId: 'd-1',
      kind: 'question',
      answerMethod: undefined,
      rpcId: 7,
    });
  });

  it('正文已在请求里时不当作引用', () => {
    // 标准 permission / 老版 question 自带正文，不该再读一次
    expect(
      parseInteractionRef(
        { sessionId: 's', requestId: 'r', kind: 'question', questions: [] },
        1,
      ),
    ).toBeNull();
    expect(
      parseInteractionRef(
        { sessionId: 's', requestId: 'r', kind: 'permission', toolCall: {} },
        1,
      ),
    ).toBeNull();
  });

  it('缺会话或 kind 不认识时返回 null', () => {
    expect(parseInteractionRef({ requestId: 'r', kind: 'question' }, 1)).toBeNull();
    expect(parseInteractionRef({ sessionId: 's', kind: 'other' }, 1)).toBeNull();
  });
});

describe('InteractionBridge', () => {
  it('当前会话的审批请求交给界面，不应答', () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: id => id === 's1',
      onRequest: event => received.push(event),
    });
    bridge.start();

    emit(
      'session/request_permission',
      {
        sessionId: 's1',
        toolCall: { toolCallId: 'tc', title: 't' },
        options: [{ optionId: 'a', name: 'A', kind: 'allow_once' }],
        _meta: { requestId: 'r', interactionVersion: 'v' },
      },
      5,
    );

    expect(received).toHaveLength(1);
    expect(responded).toHaveLength(0); // 等用户答，不预答
    bridge.stop();
  });

  it('其他会话的请求立刻兜底 cancelled', () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: id => id === 's1',
      onRequest: event => received.push(event),
    });
    bridge.start();

    emit(
      'session/request_permission',
      {
        sessionId: 'other',
        toolCall: { toolCallId: 'tc' },
        options: [{ optionId: 'a', name: 'A', kind: 'allow_once' }],
        _meta: { requestId: 'r', interactionVersion: 'v' },
      },
      6,
    );

    expect(received).toHaveLength(0);
    expect(responded).toEqual([
      { rpcId: 6, result: { outcome: { outcome: 'cancelled' } } },
    ]);
    bridge.stop();
  });

  it('结构不认识时兜底，不让服务端等', () => {
    const { client, emit, responded } = fakeClient();
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      onRequest: () => undefined,
    });
    bridge.start();

    emit('session/request_permission', { sessionId: 's1' }, 7);
    expect(responded).toHaveLength(1);
    bridge.stop();
  });

  it('未知方法一律兜底', () => {
    const { client, emit, responded } = fakeClient();
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      onRequest: () => undefined,
    });
    bridge.start();

    emit('some/unknown/method', {}, 8);
    expect(responded).toHaveLength(1);
    bridge.stop();
  });

  it('只带引用的请求：读正文后交给界面', async () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const asked: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      loadBody: async ref => {
        asked.push(ref);
        return {
          questions: [
            {
              header: '任务类型',
              question: '接下来做什么？',
              options: [{ label: '写代码' }, { label: '修 bug' }],
              multiSelect: false,
            },
          ],
        };
      },
      onRequest: event => received.push(event),
    });
    bridge.start();

    emit(
      '_monkeyai/session/interaction/request',
      {
        deliveryId: 'd-1',
        interactionVersion: 'v-1',
        kind: 'question',
        requestId: 'r-1',
        sessionId: 's-1',
      },
      5,
    );
    await Promise.resolve();
    await Promise.resolve();

    // 按引用去读了正文
    expect(asked).toEqual([
      expect.objectContaining({ requestId: 'r-1', kind: 'question' }),
    ]);
    // 正文补齐引用字段后归一成功
    expect(received).toHaveLength(1);
    const event = received[0] as { kind: string; value: { requestId: string; questions: unknown[] } };
    expect(event.kind).toBe('question');
    expect(event.value.requestId).toBe('r-1');
    expect(event.value.questions).toHaveLength(1);
    // 等用户答，不预答
    expect(responded).toHaveLength(0);
    bridge.stop();
  });

  it('没有读取通道时兜底取消，不让服务端干等', () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      onRequest: event => received.push(event),
    });
    bridge.start();

    emit(
      '_monkeyai/session/interaction/request',
      {
        deliveryId: 'd-1',
        interactionVersion: 'v-1',
        kind: 'question',
        requestId: 'r-1',
        sessionId: 's-1',
      },
      6,
    );

    expect(received).toHaveLength(0);
    expect(responded).toHaveLength(1);
    bridge.stop();
  });

  it('读正文失败时兜底取消', async () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      loadBody: async () => {
        throw new Error('read/interaction 500');
      },
      onRequest: event => received.push(event),
    });
    bridge.start();

    emit(
      '_monkeyai/session/interaction/request',
      {
        deliveryId: 'd-1',
        interactionVersion: 'v-1',
        kind: 'permission',
        requestId: 'r-2',
        sessionId: 's-1',
      },
      7,
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(received).toHaveLength(0);
    expect(responded).toEqual([
      { rpcId: 7, result: { outcome: { outcome: 'cancelled' } } },
    ]);
    bridge.stop();
  });

  it('stop 之后不再转发', () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      onRequest: event => received.push(event),
    });
    bridge.start();
    bridge.stop();

    emit(
      'session/request_permission',
      {
        sessionId: 's1',
        toolCall: { toolCallId: 'tc' },
        options: [{ optionId: 'a', name: 'A', kind: 'allow_once' }],
        _meta: { requestId: 'r', interactionVersion: 'v' },
      },
      9,
    );

    expect(received).toHaveLength(0);
    expect(responded).toHaveLength(0);
  });

  it('重复 start 只订阅一次', () => {
    const { client, emit, responded } = fakeClient();
    const received: unknown[] = [];
    const bridge = new InteractionBridge({
      client,
      accept: () => true,
      onRequest: event => received.push(event),
    });
    bridge.start();
    bridge.start();

    emit(
      'session/request_permission',
      {
        sessionId: 's1',
        toolCall: { toolCallId: 'tc' },
        options: [{ optionId: 'a', name: 'A', kind: 'allow_once' }],
        _meta: { requestId: 'r', interactionVersion: 'v' },
      },
      10,
    );

    expect(received).toHaveLength(1);
    expect(responded).toHaveLength(0);
    bridge.stop();
  });
});
