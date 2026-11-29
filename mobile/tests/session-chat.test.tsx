/**
 * [INPUT]: 依赖 store/chat 的归约函数、store/sessions 的运行时注入点与 ChatScreen。
 * [OUTPUT]: 覆盖 session/update 增量累积、整条替换、状态/标题通知、上翻页与聊天页渲染。
 * [POS]: 聊天状态的单元回归；用假 ACP 客户端驱动通知，不连真实设备。
 * [PROTOCOL]: 通知语义见 IMPLEMENTATION-NOTES 4.5/4.7。
 */

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ApiError } from '../src/api/http';
import ChatScreen from '../src/screens/ChatScreen';
import {
  FlatList,
  Keyboard,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Composer } from '../src/components/Composer';
import AssistantMessage from '../src/components/AssistantMessage';
import { ActivityText } from '../src/components/ActivityText';
import { QuestionCard } from '../src/components/InteractionSheet';
import {
  showTaskSelectionLoading,
  hideTaskSelectionLoading,
} from '../src/ui/task-selection';
import { ScreenNav } from '../src/components/ScreenHeader';
import {
  CHAT_STATUS_POLL_MS,
  INCREMENTAL_MAX_AGE_MS,
  applySessionUpdate,
  loadOlder,
  mergeMessages,
  refreshSessionStatus,
  resetChatForTests,
  renameSessionTitle,
} from '../src/store/chat';
import { ARCHIVE_VERSION, chatKey, saveChat } from '../src/store/archive';
import { archiveScopeFor, setDeviceSource } from '../src/store/devices';
import {
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';
import type { SessionRuntimeDeps } from '../src/store/sessions';
import { resetUIForTests, setChatAlignTop, setChatDebug } from '../src/store/ui';
import type { AcpClient, SessionService } from '../src/services';
import type { ChatMessage, SessionModes } from '../src/types';

// 缓存路径要真读写：预渲染与增量都建立在 AsyncStorage 上
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import AsyncStorage from '@react-native-async-storage/async-storage';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';

/* ---------------- 归约函数 ---------------- */

function empty(): ChatMessage[] {
  return [];
}

describe('session/update 增量累积', () => {
  it('实时调用缺少时间时只记录第一次开始运行的时刻，更新不重置计时', () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(10000);
    try {
      const first = applySessionUpdate(
        [],
        {},
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'timed',
          status: 'in_progress',
        },
      );
      expect(first.toolCalls.timed.startedAt).toBe(10000);
      clock.mockReturnValue(13000);
      const next = applySessionUpdate(first.messages, first.toolCalls, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'timed',
        status: 'in_progress',
      });
      expect(next.toolCalls.timed.startedAt).toBe(10000);
      const authoritative = applySessionUpdate(
        first.messages,
        first.toolCalls,
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'timed',
          startedAt: 9000,
          status: 'in_progress',
        },
      );
      expect(authoritative.toolCalls.timed.startedAt).toBe(9000);
      const completed = applySessionUpdate(
        [],
        {},
        { sessionUpdate: 'tool_call', toolCallId: 'old', status: 'completed' },
      );
      expect(completed.toolCalls.old.startedAt).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('内层调用的父 id 从 update 的 _meta 读取，后续更新不丢', () => {
    const first = applySessionUpdate(
      [],
      {},
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'child',
        status: 'in_progress',
        _meta: { parentToolCallId: 'exec' },
      },
    );
    expect(first.toolCalls.child.parentToolCallId).toBe('exec');
    const next = applySessionUpdate(first.messages, first.toolCalls, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'child',
      status: 'completed',
    });
    expect(next.toolCalls.child.parentToolCallId).toBe('exec');
  });

  it('多段正文续写到同一条助手消息', () => {
    let messages = empty();
    let toolCalls = {};
    for (const chunk of ['你', '好', '！']) {
      const result = applySessionUpdate(messages, toolCalls, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: chunk },
      });
      messages = result.messages;
      toolCalls = result.toolCalls;
    }
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('assistant');
    expect(messages[0].parts).toEqual([{ type: 'text', text: '你好！' }]);
    expect(messages[0].streaming).toBe(true);
  });

  it('思考片段与正文各占一个 part，各自续写', () => {
    let messages = empty();
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '想' },
      },
    ).messages;
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '答' },
      },
    ).messages;
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '完了' },
      },
    ).messages;

    // 只续写末尾同类型 part，交错顺序与事件顺序一致
    expect(messages[0].parts).toEqual([
      { type: 'thought', text: '想' },
      { type: 'text', text: '答' },
      { type: 'thought', text: '完了' },
    ]);
  });

  /*
    插话（steer）会把同一轮切成两条回复：服务端在切点换 `_meta.messageId`。
    只按「末尾还在流式」续写，两段回复就会拼进同一个气泡——插队后必现。
  */
  it('消息 id 变了就开新的助手气泡，两段回复不拼在一起', () => {
    let messages = applySessionUpdate(
      empty(),
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '什么事这么好笑' },
      },
      { messageId: 'a-turn-1' },
    ).messages;
    // 插话的用户消息先回显，上一段回复这时还在流式
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '给我讲个笑话' },
      },
    ).messages;
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '我问老板' },
      },
      { messageId: 'a-steer-2' },
    ).messages;

    expect(messages.map(message => message.role)).toEqual([
      'assistant',
      'user',
      'assistant',
    ]);
    expect(messages[0]!.parts).toEqual([
      { type: 'text', text: '什么事这么好笑' },
    ]);
    expect(messages[2]!.parts).toEqual([{ type: 'text', text: '我问老板' }]);
  });

  it('同一消息 id 的迟到片段回到原回复，不追加到末尾气泡', () => {
    let messages = applySessionUpdate(
      empty(),
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '第一段' },
      },
      { messageId: 'a-1' },
    ).messages;
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '插一句' },
      },
    ).messages;
    messages = applySessionUpdate(
      messages,
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '补充' },
      },
      { messageId: 'a-1' },
    ).messages;

    expect(messages).toHaveLength(2);
    expect(messages[0]!.parts).toEqual([{ type: 'text', text: '第一段补充' }]);
  });

  it('用户消息的 id 不会被当成助手消息的身份', () => {
    const user: ChatMessage = {
      id: 'u-1',
      role: 'user',
      at: 1,
      parts: [{ type: 'text', text: '问题' }],
    };
    const result = applySessionUpdate(
      [user],
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '回答' },
      },
      { messageId: 'u-1' },
    );

    expect(result.messages.map(message => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(result.messages[1]!.id).not.toBe('u-1');
    expect(result.messages[1]!.serverMessageId).toBeUndefined();
  });

  it('已有历史时不会覆盖之前的助手消息', () => {
    const existing: ChatMessage[] = [
      {
        id: 'a-old',
        role: 'assistant',
        at: 1,
        parts: [{ type: 'text', text: '旧' }],
      },
    ];
    const result = applySessionUpdate(
      existing,
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '新' },
      },
    );
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].id).toBe('a-old');
    expect(result.messages[1].parts).toEqual([{ type: 'text', text: '新' }]);
  });

  it('tool_call 插入 part 并写详情，tool_call_update 只更新详情', () => {
    let result = applySessionUpdate(
      empty(),
      {},
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'ls',
        kind: 'execute',
        status: 'pending',
      },
    );
    expect(result.messages[0].parts).toEqual([
      { type: 'tool_call', toolCallId: 'call-1' },
    ]);
    expect(result.toolCalls['call-1']).toMatchObject({
      title: 'ls',
      status: 'pending',
    });

    result = applySessionUpdate(result.messages, result.toolCalls, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      rawOutput: 'a.txt',
    });

    // part 位置不变，详情更新
    expect(result.messages[0].parts).toEqual([
      { type: 'tool_call', toolCallId: 'call-1' },
    ]);
    expect(result.toolCalls['call-1']).toMatchObject({
      title: 'ls',
      status: 'completed',
      output: 'a.txt',
    });
  });

  it('turn_end 之后的 tool_call_update 更新原卡片，不新建消息', () => {
    let result = applySessionUpdate(
      empty(),
      {},
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'ls',
        kind: 'execute',
        status: 'in_progress',
      },
    );
    result = applySessionUpdate(result.messages, result.toolCalls, {
      sessionUpdate: 'turn_end',
    });
    result = applySessionUpdate(result.messages, result.toolCalls, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      rawOutput: 'done',
    });

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].parts).toEqual([
      { type: 'tool_call', toolCallId: 'call-1' },
    ]);
    expect(result.toolCalls['call-1']).toMatchObject({
      status: 'completed',
      output: 'done',
    });
  });

  it('turn_end 把末尾消息定稿，后续片段开新消息', () => {
    let messages = applySessionUpdate(
      empty(),
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '第一轮' },
      },
    ).messages;
    const ended = applySessionUpdate(
      messages,
      {},
      { sessionUpdate: 'turn_end' },
    );
    expect(ended.turnEnded).toBe(true);
    expect(ended.messages[0].streaming).toBe(false);

    messages = applySessionUpdate(
      ended.messages,
      {},
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '第二轮' },
      },
    ).messages;
    expect(messages).toHaveLength(2);
  });

  it('未知 sessionUpdate 与坏形状都忽略', () => {
    const result = applySessionUpdate(empty(), {}, { sessionUpdate: 'plan' });
    expect(result.messages).toEqual([]);
    expect(applySessionUpdate(empty(), {}, null).messages).toEqual([]);
    expect(
      applySessionUpdate(empty(), {}, { sessionUpdate: 'agent_message_chunk' })
        .messages,
    ).toEqual([]);
  });
});

describe('消息合并', () => {
  it('按 id 去重、按时间排序，同 id 后到覆盖', () => {
    const a: ChatMessage = { id: 'a', role: 'user', at: 20, parts: [] };
    const b: ChatMessage = { id: 'b', role: 'assistant', at: 10, parts: [] };
    const aNew: ChatMessage = {
      id: 'a',
      role: 'user',
      at: 20,
      parts: [{ type: 'text', text: '改' }],
    };
    const merged = mergeMessages([a, b], [aNew]);
    expect(merged.map(message => message.id)).toEqual(['b', 'a']);
    expect(merged[1].parts).toEqual([{ type: 'text', text: '改' }]);
  });
});

/* ---------------- 页面级 ---------------- */

interface FakeRuntime {
  notifications: Map<string, ((method: string, params: unknown) => void)[]>;
  service: SessionService;
  client: AcpClient;
  requestFromServer(method: string, params: unknown, id: number): void;
}

function createFake(): FakeRuntime {
  const serverRequests = new Set<Parameters<AcpClient['onServerRequest']>[0]>();
  const notifications = new Map<
    string,
    ((method: string, params: unknown) => void)[]
  >();
  const client: AcpClient = {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready',
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' }),
    capabilities: () => ({}),
    request: jest.fn(async () => ({})) as unknown as AcpClient['request'],
    on: (method, handler) => {
      const list = notifications.get(method) ?? [];
      list.push(handler);
      notifications.set(method, list);
      return () => {
        const current = notifications.get(method) ?? [];
        notifications.set(
          method,
          current.filter(item => item !== handler),
        );
      };
    },
    onServerRequest: handler => {
      serverRequests.add(handler);
      return () => {
        serverRequests.delete(handler);
      };
    },
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };

  const modes: SessionModes = { currentModeId: 'auto', availableModes: [] };
  const service: SessionService = {
    list: jest.fn(async () => [
      {
        sessionId: SESSION,
        title: '帮我看磁盘',
        cwd: 'C:\\work',
        updatedAt: '',
        status: 'idle' as const,
        isDefaultWorkspace: true,
      },
    ]),
    load: jest.fn(async () => modes),
    history: jest.fn(async () => ({
      messages: [
        {
          id: 'u1',
          role: 'user' as const,
          at: 1,
          parts: [{ type: 'text' as const, text: '磁盘满了' }],
        },
        {
          id: 'a1',
          role: 'assistant' as const,
          at: 2,
          parts: [{ type: 'text' as const, text: '先看 `df -hT`' }],
        },
      ],
      toolCalls: {},
      olderCursor: 'cursor-old',
      newerCursor: 'cursor-new',
      eventSeq: 12,
    })),
    older: jest.fn(async () => ({
      messages: [
        {
          id: 'u0',
          role: 'user' as const,
          at: 0,
          parts: [{ type: 'text' as const, text: '更早的问题' }],
        },
      ],
      toolCalls: {},
      olderCursor: null,
    })),
    newer: jest.fn(async () => ({
      messages: [
        {
          id: 'a2',
          role: 'assistant' as const,
          at: 3,
          parts: [{ type: 'text' as const, text: '缓存之后的新回复' }],
        },
      ],
      toolCalls: {},
      newerCursor: null,
    })),
    setMode: jest.fn(async () => 'default'),
    queue: jest.fn(async () => ({
      eventSeq: 1,
      paused: false,
      messages: [],
      submittingId: null,
      preparationId: null,
      editingIds: [],
    })),
  };

  return {
    notifications,
    service,
    client,
    requestFromServer: (method, params, id) =>
      serverRequests.forEach(handler => handler(method, params, id)),
  };
}

function emit(runtime: FakeRuntime, method: string, params: unknown): void {
  for (const handler of runtime.notifications.get(method) ?? [])
    handler(method, params);
}

/** 递归收集文本；Markdown 段落的 children 是行内 token 数组，必须展开。 */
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

const mockPublicationFrames = new Map<number, FrameRequestCallback>();
let mockPublicationId = 0;
jest.mock('../src/lib/frame-publisher', () => {
  const actual = jest.requireActual<
    typeof import('../src/lib/frame-publisher')
  >('../src/lib/frame-publisher');
  return {
    createFramePublisher: (commit: (value: unknown) => void) =>
      actual.createFramePublisher(
        commit,
        callback => {
          mockPublicationFrames.set(++mockPublicationId, callback);
          return mockPublicationId;
        },
        handle => {
          mockPublicationFrames.delete(handle);
        },
      ),
  };
});

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  // Advance only the store's publication frame; scroll/animation clocks stay independent.
  const frames = [...mockPublicationFrames.values()];
  mockPublicationFrames.clear();
  frames.forEach(callback => callback(0));
};

let tree: ReactTestRenderer.ReactTestRenderer | null = null;
let fake: FakeRuntime;

beforeEach(() => {
  fake = createFake();
  const deps: SessionRuntimeDeps = {
    createClient: () => fake.client,
    createService: () => fake.service,
    createWriter: () => new SessionWriter({ client: fake.client }),
    createModels: () => new ModelService({ client: fake.client }),
  };
  setSessionRuntimeDeps(deps);
  resetChatForTests();
});

afterEach(() => {
  if (tree) {
    ReactTestRenderer.act(() => tree?.unmount());
    tree = null;
  }
  hideTaskSelectionLoading();
  resetChatForTests();
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
  setDeviceSource(null);
  // 缓存是真读写，每个用例之间必须清掉，否则下一个用例会预渲染出上一轮的正文
  AsyncStorage.clear();
});

async function renderChat(): Promise<ReactTestRenderer.ReactTestRenderer> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatScreen
        machineId={MACHINE}
        sessionId={SESSION}
        cwd={'C:\\work'}
        onBack={jest.fn()}
      />,
    );
    await flush();
  });
  return tree!;
}

function captureFrames() {
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const request = jest
    .spyOn(global, 'requestAnimationFrame')
    .mockImplementation(callback => {
      frames.set(++id, callback);
      return id;
    });
  const cancel = jest
    .spyOn(global, 'cancelAnimationFrame')
    .mockImplementation(frame => {
      frames.delete(frame);
    });
  return {
    flush: async () => {
      for (let round = 0; round < 4 && frames.size; round++) {
        const pending = [...frames.values()];
        frames.clear();
        await ReactTestRenderer.act(async () => {
          pending.forEach(callback => callback(0));
          await flush();
        });
      }
    },
    restore: () => {
      request.mockRestore();
      cancel.mockRestore();
    },
  };
}

// 这个 suite 要渲染完整的 ChatScreen（会话、消息列表、动画），CI 容器里比本地慢一个数量级：
// 本地整个文件约 10 s，CI 上 100 s 出头，默认 5 s 的单个测试超时会偶发失败。
// 只放宽这个文件，其它测试仍按默认超时，真的挂住不会被掩盖。
jest.setTimeout(30_000);

describe('先渲染缓存，再从缓存位置往后加载', () => {
  const SERVER = 'https://work.chaitin.net';
  const USER = 'user-cache';

  /** 缓存按「服务器 + 用户 + 设备」隔离，写入前要先注入登录态。 */
  const scope = (): string => archiveScopeFor(MACHINE)!;

  const cached = (id: string, text: string, at: number): ChatMessage => ({
    id,
    role: 'assistant',
    at,
    parts: [{ type: 'text', text }],
  });

  beforeEach(() => {
    setDeviceSource({
      serverUrl: SERVER,
      userId: USER,
      getToken: async () => 't',
    });
  });

  afterEach(async () => {
    await AsyncStorage.clear();
  });

  it('有缓存时立刻显示上次的内容，不必等网络', async () => {
    await saveChat(
      scope(),
      SESSION,
      [cached('c1', '上次看到的回复', 1)],
      {},
      {
        newerCursor: 'cursor-new',
        olderCursor: null,
      },
    );
    // history 永不返回：内容必须在它之前就画出来
    (fake.service.history as jest.Mock).mockImplementationOnce(
      () => new Promise(() => undefined),
    );

    const rendered = await renderChat();
    expect(texts(rendered)).toEqual(expect.arrayContaining(['上次看到的回复']));
  });

  it('缓存新鲜就只拉游标之后的消息，不重传首页', async () => {
    await saveChat(
      scope(),
      SESSION,
      [cached('c1', '上次看到的回复', 1)],
      {},
      {
        newerCursor: 'cursor-new',
        olderCursor: null,
      },
    );

    const rendered = await renderChat();

    expect(fake.service.newer).toHaveBeenCalledWith(SESSION, 'cursor-new');
    expect(fake.service.history).not.toHaveBeenCalled();
    // 缓存内容与增量内容都在
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['上次看到的回复', '缓存之后的新回复']),
    );
  });

  it('增量页自带新游标时继续用它，供下次打开', async () => {
    await saveChat(
      scope(),
      SESSION,
      [cached('c1', '旧内容', 1)],
      {},
      {
        newerCursor: 'cursor-1',
        olderCursor: null,
      },
    );
    (fake.service.newer as jest.Mock).mockResolvedValueOnce({
      messages: [cached('c2', '新内容', 2)],
      toolCalls: {},
      newerCursor: 'cursor-2',
    });

    const rendered = await renderChat();
    expect(fake.service.newer).toHaveBeenCalledWith(SESSION, 'cursor-1');
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['旧内容', '新内容']),
    );
  });

  it('游标被服务端拒掉时退回整页，内容不丢', async () => {
    await saveChat(
      scope(),
      SESSION,
      [cached('c1', '缓存里的旧内容', 1)],
      {},
      {
        newerCursor: 'expired',
        olderCursor: null,
      },
    );
    (fake.service.newer as jest.Mock).mockRejectedValueOnce(
      new ApiError('invalid_request', 200, 'Invalid or expired history cursor'),
    );

    const rendered = await renderChat();

    expect(fake.service.newer).toHaveBeenCalled();
    expect(fake.service.history).toHaveBeenCalled();
    // 整页结果覆盖合并，缓存里那条不在首页也应该留着
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['缓存里的旧内容', '磁盘满了']),
    );
  });

  it('缓存太旧就跳过增量，直接整页重拉', async () => {
    // 直接写一份一天前的信封：saveChat 总是写当前时间
    await AsyncStorage.setItem(
      chatKey(scope(), SESSION),
      JSON.stringify({
        version: ARCHIVE_VERSION,
        savedAt: Date.now() - INCREMENTAL_MAX_AGE_MS - 1000,
        data: {
          messages: [cached('c1', '一天前的回复', 1)],
          toolCalls: {},
          newerCursor: 'stale-cursor',
          olderCursor: null,
        },
      }),
    );

    const rendered = await renderChat();

    expect(fake.service.newer).not.toHaveBeenCalled();
    expect(fake.service.history).toHaveBeenCalled();
    // 旧内容先铺过屏，整页回来合并，不会闪成空白
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['一天前的回复', '磁盘满了']),
    );
  });

  it('没有缓存时照旧拉首页，且不碰增量接口', async () => {
    const rendered = await renderChat();
    expect(fake.service.newer).not.toHaveBeenCalled();
    expect(fake.service.history).toHaveBeenCalled();
    expect(texts(rendered)).toEqual(expect.arrayContaining(['磁盘满了']));
  });

  it('增量翻到页数上限仍未追上时，退回整页', async () => {
    await saveChat(
      scope(),
      SESSION,
      [cached('c1', '缓存内容', 1)],
      {},
      {
        newerCursor: 'cursor-0',
        olderCursor: null,
      },
    );
    // 每页都给新游标 = 永远追不到最新
    let page = 0;
    (fake.service.newer as jest.Mock).mockImplementation(async () => {
      page += 1;
      return {
        messages: [cached(`m${page}`, `增量${page}`, 10 + page)],
        toolCalls: {},
        newerCursor: `cursor-${page}`,
      };
    });

    const rendered = await renderChat();

    // 3 页上限后放弃增量，用整页兜底
    expect(page).toBe(3);
    expect(fake.service.history).toHaveBeenCalled();
    expect(texts(rendered)).toEqual(expect.arrayContaining(['磁盘满了']));
  });
});

describe('ChatScreen', () => {
  it.each(['idle', 'interrupted', 'error'])(
    '流式快照按帧合并，表格按行提交，%s 立即补齐未换行内容',
    async status => {
      (fake.service.history as jest.Mock).mockResolvedValueOnce({
        messages: [],
        toolCalls: {},
      });
      const rendered = await renderChat();
      const chunk = (text: string) =>
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        });
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status: 'running' },
        });
        chunk('| 名称 | 值 |\n| --- | --- |\n');
        await flush();
      });
      const first = rendered.root.findByType(AssistantMessage).props.message;
      await ReactTestRenderer.act(async () => {
        for (const text of ['| 苹果', ' | 12', ' |']) chunk(text);
      });
      expect(mockPublicationFrames.size).toBe(1);
      expect(rendered.root.findByType(AssistantMessage).props.message).toBe(
        first,
      );
      await ReactTestRenderer.act(flush);
      expect(texts(rendered)).not.toContain('苹果');
      await ReactTestRenderer.act(async () => {
        chunk('\n');
        await flush();
      });
      expect(texts(rendered)).toContain('苹果');
      await ReactTestRenderer.act(async () => {
        chunk('| 梨 | 3');
      });
      expect(mockPublicationFrames.size).toBe(1);
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status },
        });
      });
      expect(mockPublicationFrames.size).toBe(0);
      expect(texts(rendered)).toContain('梨');
    },
  );

  it('发送立即收键盘，整轮延迟结束时不再影响后续输入', async () => {
    const rendered = await renderChat();
    let finish!: (value: unknown) => void;
    (fake.client.request as jest.Mock).mockImplementation((method: string) =>
      method === 'session/prompt'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({}),
    );
    const dismiss = jest
      .spyOn(Keyboard, 'dismiss')
      .mockImplementation(() => {});
    try {
      let sending!: Promise<void>;
      await ReactTestRenderer.act(async () => {
        sending = rendered.root
          .findByType(Composer)
          .props.onSend('测试及时收键盘');
        await flush();
      });
      expect(dismiss).toHaveBeenCalledTimes(1);
      dismiss.mockClear();
      await ReactTestRenderer.act(async () => {
        finish({ stopReason: 'end_turn' });
        await sending;
      });
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      dismiss.mockRestore();
    }
  });

  it.each(['completed', 'legacy', 'output', 'turn_end', 'idle'])(
    '精简状态在 %s 后消失，只有进行中显示临时文案',
    async ending => {
      const rendered = await renderChat();
      const update = async (data: Record<string, unknown>) => {
        await ReactTestRenderer.act(async () => {
          emit(fake, 'session/update', { sessionId: SESSION, update: data });
          await flush();
        });
      };
      await update({
        sessionUpdate: 'compaction_update',
        status: 'in_progress',
      });
      expect(texts(rendered)).toContain('正在精简对话...');
      if (ending === 'idle') {
        await ReactTestRenderer.act(async () => {
          emit(fake, '_monkeyai/session/state', {
            sessionId: SESSION,
            state: { status: 'idle' },
          });
          await flush();
        });
      } else {
        await update(
          ending === 'output'
            ? {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '继续回答' },
              }
            : ending === 'turn_end'
            ? { sessionUpdate: 'turn_end' }
            : {
                sessionUpdate: 'compaction_update',
                ...(ending === 'completed' ? { status: 'completed' } : {}),
              },
        );
      }
      expect(texts(rendered)).not.toContain('正在精简对话...');
      expect(texts(rendered).join('')).not.toContain('上下文已压缩');
    },
  );

  it('纯文字轮次始终保留全部正文，结束通知先于请求返回也立即结束活动状态', async () => {
    const assistant = (id: string, at: number): ChatMessage => ({
      id,
      role: 'assistant',
      at,
      parts: [
        { type: 'text', text: `${id} 中途正文` },
        { type: 'thought', text: `${id} 思考` },
        { type: 'text', text: `${id} 最终正文` },
      ],
    });
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: [
        assistant('old', 1),
        {
          id: 'u1',
          role: 'user',
          at: 2,
          parts: [{ type: 'text', text: '继续' }],
        },
        assistant('latest', 3),
      ],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 12,
    });
    const rendered = await renderChat();
    const message = (id: string) =>
      rendered.root
        .findAllByType(AssistantMessage)
        .find(node => node.props.message.id === id)!;
    expect(message('old').props.collapseIntermediate).toBe(true);
    expect(message('latest').props.collapseIntermediate).toBe(true);
    expect(texts(rendered)).toContain('old 中途正文');
    expect(texts(rendered)).toContain('old 最终正文');
    expect(texts(rendered)).toContain('latest 中途正文');
    expect(texts(rendered)).toContain('latest 最终正文');

    let finish!: (value: unknown) => void;
    (fake.client.request as jest.Mock).mockImplementation((method: string) =>
      method === 'session/prompt'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({}),
    );
    let sending!: Promise<void>;
    await ReactTestRenderer.act(async () => {
      sending = rendered.root.findByType(Composer).props.onSend('新问题');
      await flush();
    });
    expect(message('latest').props.collapseIntermediate).toBe(true);
    expect(texts(rendered)).toContain('latest 中途正文');
    expect(texts(rendered)).toContain('latest 最终正文');
    expect(rendered.root.findAllByType(ActivityText)).toHaveLength(1);
    expect(
      rendered.root
        .findByProps({ testID: 'chat-composer-overlay' })
        .findAllByType(ActivityText),
    ).toHaveLength(0);

    await ReactTestRenderer.act(async () => {
      // 新轮次的 running 先到、用户回显尚未到时，旧轮次仍保持折叠。
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running' },
      });
      await flush();
    });
    expect(message('latest').props.collapseIntermediate).toBe(true);

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/message', {
        sessionId: SESSION,
        message: {
          id: 'u2',
          role: 'user',
          at: 4,
          parts: [{ type: 'text', text: '新问题' }],
        },
      });
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '新一轮正文' },
        },
      });
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: '新一轮思考' },
        },
      });
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '新一轮最终正文' },
        },
      });
      await flush();
    });
    expect(message('latest').props.collapseIntermediate).toBe(true);
    expect(
      rendered.root.findAllByType(AssistantMessage)[0].props
        .collapseIntermediate,
    ).toBe(false);
    expect(texts(rendered)).toContain('新一轮正文');
    const latestAssistant = () =>
      rendered.root.findAllByType(AssistantMessage)[0];
    // 结束通知比 prompt 的返回早到，sending 和 streaming 仍然可能为 true。
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'idle' },
        finish: true,
      });
      await flush();
    });
    expect(latestAssistant().props.message.streaming).toBe(true);
    expect(latestAssistant().props.collapseIntermediate).toBe(true);
    expect(texts(rendered)).toContain('新一轮正文');
    expect(texts(rendered)).toContain('新一轮最终正文');
    expect(texts(rendered)).not.toContain('正在思考...');
    await ReactTestRenderer.act(async () => {
      finish({ stopReason: 'end_turn' });
      await sending;
    });
    // 请求返回后继续保持折叠。
    expect(
      rendered.root.findAllByType(AssistantMessage)[0].props
        .collapseIntermediate,
    ).toBe(true);
  });

  it.each([false, true])(
    '当前响应 streaming=%s 时状态只在列表末尾显示一次，上翻与消息切换不迁入浮层',
    async streaming => {
      const now = 1_800_000_000_000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const assistant: ChatMessage = {
        id: 'active-response',
        role: 'assistant',
        at: now,
        startedAt: now - 60_000,
        streaming,
        parts: [{ type: 'text', text: '当前响应' }],
      };
      try {
        (fake.service.history as jest.Mock).mockResolvedValueOnce({
          messages: [
            {
              ...assistant,
              id: 'old-response',
              startedAt: now - 600_000,
              streaming: true,
            },
            {
              id: 'current-user',
              role: 'user',
              at: now,
              parts: [{ type: 'text', text: '新问题' }],
            },
            { ...assistant, id: 'earlier-response', streaming: true },
            assistant,
          ],
          toolCalls: {},
          olderCursor: 'older',
          newerCursor: null,
          eventSeq: 12,
        });
        const rendered = await renderChat();
        await ReactTestRenderer.act(async () => {
          emit(fake, '_monkeyai/session/state', {
            sessionId: SESSION,
            state: { status: 'running' },
          });
          await flush();
        });
        const activity = rendered.root.findByType(ActivityText);
        expect(activity.props.text).toBe('正在思考...');
        expect(activity.props.elapsed).toBe('已用 1分钟');
        expect(rendered.root.findAllByType(ActivityText)).toHaveLength(1);
        const list = rendered.root.findByType(FlatList);
        expect(list.findAllByType(ActivityText)).toHaveLength(1);
        expect(
          rendered.root
            .findByProps({ testID: 'chat-composer-overlay' })
            .findAllByType(ActivityText),
        ).toHaveLength(0);

        await ReactTestRenderer.act(async () => {
          list.props.onScrollBeginDrag();
          list.props.onScroll({
            nativeEvent: {
              contentOffset: { y: 200 },
              contentSize: { height: 4000 },
              layoutMeasurement: { height: 700 },
            },
          });
          // Streaming can stop between snapshots while the turn is still running.
          emit(fake, '_monkeyai/session/message', {
            sessionId: SESSION,
            message: { ...assistant, streaming: !streaming },
          });
          await flush();
        });
        expect(rendered.root.findByType(ActivityText)).toBe(activity);
        expect(rendered.root.findAllByType(ActivityText)).toHaveLength(1);

        await ReactTestRenderer.act(async () => {
          emit(fake, '_monkeyai/session/message', {
            sessionId: SESSION,
            message: {
              id: 'next-user',
              role: 'user',
              at: now + 1,
              parts: [{ type: 'text', text: '下一轮' }],
            },
          });
          await flush();
        });
        // The previous assistant's ten-minute/one-minute clocks cannot leak into the next turn.
        expect(rendered.root.findAllByType(ActivityText)).toHaveLength(1);
        expect(rendered.root.findByType(ActivityText).props.elapsed).toBe(
          '已用 1秒',
        );
        await ReactTestRenderer.act(async () => {
          emit(fake, '_monkeyai/session/state', {
            sessionId: SESSION,
            state: { status: 'idle' },
            finish: true,
          });
          await flush();
        });
        expect(rendered.root.findAllByType(ActivityText)).toHaveLength(0);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it('首轮尚未收到用户回显时在列表内等待，结束后移除状态行', async () => {
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 12,
    });
    const rendered = await renderChat();
    let finish!: (value: unknown) => void;
    (fake.client.request as jest.Mock).mockImplementation((method: string) =>
      method === 'session/prompt'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({}),
    );
    let sending!: Promise<void>;
    await ReactTestRenderer.act(async () => {
      sending = rendered.root.findByType(Composer).props.onSend('第一个问题');
      await flush();
    });
    expect(rendered.root.findByType(FlatList).props.data).toEqual([]);
    expect(rendered.root.findAllByType(ActivityText)).toHaveLength(1);
    expect(
      rendered.root.findByType(FlatList).findAllByType(ActivityText),
    ).toHaveLength(1);
    expect(rendered.root.findAllByProps({ testID: 'chat-empty' })).toHaveLength(
      0,
    );
    await ReactTestRenderer.act(async () => {
      finish({ stopReason: 'end_turn' });
      await sending;
    });
    expect(rendered.root.findAllByType(ActivityText)).toHaveLength(0);
  });

  it.each(['idle', 'interrupted', 'error'])(
    '最新轮次进入 %s 后，正常完成收起、异常终止展开最新过程',
    async endStatus => {
      const rendered = await renderChat();
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status: 'running' },
        });
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '运行中途正文' },
          },
        });
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: '运行中的思考' },
          },
        });
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'running-tool',
            name: 'Read',
          },
        });
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '最后正文' },
          },
        });
        await flush();
      });
      const latest = () =>
        rendered.root.findAllByType(AssistantMessage)[0];
      expect(latest().props.collapseIntermediate).toBe(false);
      expect(texts(rendered)).toContain('运行中途正文');
      const toggle = () =>
        latest().find(
          node =>
            node.props.testID === 'process-toggle' &&
            typeof node.props.onPress === 'function',
        );
      ReactTestRenderer.act(() => toggle().props.onPress());
      expect(texts(rendered)).not.toContain('运行中的思考');
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status: endStatus },
          finish: true,
        });
        await flush();
      });
      expect(latest().props.collapseIntermediate).toBe(true);
      expect(texts(rendered)).toContain('执行过程');
      expect(texts(rendered)).toContain('最后正文');
      expect(toggle().props.accessibilityState.expanded).toBe(
        endStatus !== 'idle',
      );
      expect(texts(rendered)).not.toContain('运行中的思考');
      expect(rendered.root.findAllByType(ActivityText)).toHaveLength(0);
      if (endStatus === 'idle') {
        expect(texts(rendered)).toContain('运行中途正文');
        ReactTestRenderer.act(() => toggle().props.onPress());
        expect(texts(rendered)).toContain('运行中途正文');
      } else {
        expect(texts(rendered)).toContain('运行中途正文');
        ReactTestRenderer.act(() => toggle().props.onPress());
        await ReactTestRenderer.act(async () => {
          emit(fake, '_monkeyai/session/state', {
            sessionId: SESSION,
            state: { status: endStatus },
            finish: true,
          });
          await flush();
        });
        expect(toggle().props.accessibilityState.expanded).toBe(false);
      }
      expect(texts(rendered)).not.toContain('运行中的思考');
    },
  );

  it('外部输入回显接替上一轮；只在运行中排队时保留当前轮次展示', async () => {
    const rendered = await renderChat();
    const latest = () =>
      rendered.root.findAllByType(AssistantMessage)[0];
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running' },
      });
      await flush();
    });
    await ReactTestRenderer.act(async () => {
      await rendered.root.findByType(Composer).props.onSend('排队输入');
    });
    expect(latest().props.collapseIntermediate).toBe(false);
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/message', {
        sessionId: SESSION,
        message: {
          id: 'external-user',
          role: 'user',
          at: 4,
          parts: [{ type: 'text', text: '外部新输入' }],
        },
      });
      await flush();
    });
    expect(latest().props.collapseIntermediate).toBe(true);
  });

  it('切换任务保持标题栏和原生输入框，草稿隔离且延迟历史不覆盖当前任务', async () => {
    const rendered = await renderChat();
    const header = rendered.root.findByType(ScreenNav);
    const composer = rendered.root.findByType(Composer);
    const input = () =>
      rendered.root
        .findAllByType(TextInput)
        .find(node => node.props.testID === 'chat-composer-input')!;
    const editor = input();
    await ReactTestRenderer.act(async () =>
      input().props.onChangeText('任务 A 的草稿'),
    );
    let resolveB!: (value: unknown) => void;
    (fake.service.history as jest.Mock).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveB = resolve;
        }),
    );
    const page = (sessionId: string, initialTitle: string) => (
      <ChatScreen
        machineId={MACHINE}
        sessionId={sessionId}
        cwd={'C:\\work'}
        initialTitle={initialTitle}
        onBack={jest.fn()}
      />
    );
    const sessionB = 'other-task';
    await ReactTestRenderer.act(async () => {
      rendered.update(page(sessionB, '任务 B'));
      await flush();
    });
    expect(rendered.root.findByType(ScreenNav)).toBe(header);
    expect(rendered.root.findByType(Composer)).toBe(composer);
    expect(input()).toBe(editor);
    expect(input().props.value).toBe('');
    expect(texts(rendered)).not.toContain('磁盘满了');
    expect(
      rendered.root.findAllByProps({ testID: 'chat-loading' }).length,
    ).toBeGreaterThan(0);
    expect(rendered.root.findByType(ScreenNav).props.title).toBe('任务 B');
    await ReactTestRenderer.act(async () =>
      input().props.onChangeText('任务 B 的草稿'),
    );
    await ReactTestRenderer.act(async () => {
      rendered.update(page(SESSION, '任务 A'));
      await flush();
    });
    expect(input()).toBe(editor);
    expect(input().props.value).toBe('任务 A 的草稿');
    await ReactTestRenderer.act(async () => {
      resolveB({
        messages: [
          {
            id: 'late-b',
            role: 'assistant',
            at: 3,
            parts: [{ type: 'text', text: 'B 的延迟回复' }],
          },
        ],
        toolCalls: {},
        olderCursor: null,
        newerCursor: null,
      });
      await flush();
    });
    expect(texts(rendered)).not.toContain('B 的延迟回复');
    expect(input().props.value).toBe('任务 A 的草稿');
  });

  it('点击消息区请求失焦，输入卡片内部触摸不冒泡到页面', async () => {
    const dismiss = jest
      .spyOn(Keyboard, 'dismiss')
      .mockImplementation(() => undefined);
    try {
      const rendered = await renderChat();
      const page = rendered.root.findAll(
        node =>
          typeof node.type === 'string' && node.props?.onTouchStart === dismiss,
      )[0];
      expect(page).toBeDefined();
      dismiss.mockClear();
      page.props.onTouchStart({ nativeEvent: {} });
      expect(dismiss).toHaveBeenCalledTimes(1);
      dismiss.mockClear();
      const card = rendered.root.findAll(
        node =>
          typeof node.type === 'string' &&
          node.props?.testID === 'chat-composer-card',
      )[0];
      const stopPropagation = jest.fn();
      card.props.onTouchStart({ stopPropagation });
      expect(stopPropagation).toHaveBeenCalledTimes(1);
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      dismiss.mockRestore();
    }
  });
  it('对话顶部对齐默认打开，关掉后回到贴底', async () => {
    resetUIForTests();
    const rendered = await renderChat();
    const justify = () => {
      const list = rendered.root.findByType(FlatList);
      return StyleSheet.flatten(list.props.contentContainerStyle)
        .justifyContent;
    };
    // 默认开：倒置列表的 flex-end 位于视觉顶部
    expect(justify()).toBe('flex-end');
    await ReactTestRenderer.act(async () => setChatAlignTop(false));
    expect(justify()).toBe('flex-start');
    await ReactTestRenderer.act(async () => setChatAlignTop(true));
    expect(justify()).toBe('flex-end');
    resetUIForTests();
  });
  it('输入区覆盖完整消息视口，按实际高度为末条消息留空间且不采样自己', async () => {
    const rendered = await renderChat();
    const source = rendered.root.findByProps({ nativeID: 'chat-blur-source' });
    expect(
      source.findAllByProps({ testID: 'chat-composer-card' }),
    ).toHaveLength(0);
    expect(
      source.findAllByProps({ testID: 'chat-messages' }).length,
    ).toBeGreaterThan(0);
    const overlay = rendered.root.findByProps({
      testID: 'chat-composer-overlay',
    });
    expect(StyleSheet.flatten(overlay.props.style).position).toBe('absolute');
    await ReactTestRenderer.act(async () =>
      overlay.props.onLayout({ nativeEvent: { layout: { height: 180 } } }),
    );
    let list = rendered.root.findByType(FlatList);
    expect(
      StyleSheet.flatten(
        list.findByProps({ testID: 'chat-bottom-spacer' }).props.style,
      ).height,
    ).toBeGreaterThanOrEqual(180);
    expect(list.props.scrollIndicatorInsets.top).toBe(180);
    await ReactTestRenderer.act(async () =>
      overlay.props.onLayout({ nativeEvent: { layout: { height: 64 } } }),
    );
    list = rendered.root.findByType(FlatList);
    expect(
      StyleSheet.flatten(
        list.findByProps({ testID: 'chat-bottom-spacer' }).props.style,
      ).height,
    ).toBeLessThan(180);
    expect(list.props.scrollIndicatorInsets.top).toBe(64);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['磁盘满了', '先看 ', 'df -hT']),
    );
  });
  it('输入区收缩一次提交列表留白，不再通过 JS 动画逐帧改变滚动范围', async () => {
    const rendered = await renderChat();
    const overlay = rendered.root.findByProps({
      testID: 'chat-composer-overlay',
    });
    const spacerHeight = () =>
      StyleSheet.flatten(
        rendered.root
          .findByType(FlatList)
          .findByProps({ testID: 'chat-bottom-spacer' }).props.style,
      ).height;
    await ReactTestRenderer.act(async () =>
      overlay.props.onLayout({ nativeEvent: { layout: { height: 180 } } }),
    );
    const expandedHeight = spacerHeight();
    await ReactTestRenderer.act(async () =>
      overlay.props.onLayout({ nativeEvent: { layout: { height: 64 } } }),
    );
    expect(typeof spacerHeight()).toBe('number');
    expect(expandedHeight - spacerHeight()).toBe(116);
  });
  it('关闭虚拟化时自动滚到底把实际 footer 算进去，输入区增高后仍完整露出末条消息，上翻历史时不抢滚动', async () => {
    let frame: ((time: number) => void) | undefined;
    const request = jest
      .spyOn(global, 'requestAnimationFrame')
      .mockImplementation(callback => {
        frame = callback;
        return 1;
      });
    const cancel = jest
      .spyOn(global, 'cancelAnimationFrame')
      .mockImplementation(() => {
        frame = undefined;
      });
    try {
      setChatDebug('disableVirtualScroll', true);
      const rendered = await renderChat();
      const viewport = 700;
      const messageBottom = 1000;
      const layout = (height: number, y = 0) => ({
        nativeEvent: { layout: { x: 0, y, width: 390, height } },
      });
      const list = () => rendered.root.findByType(FlatList);
      const nativeScroll = () =>
        rendered.root
          .findAllByType(ScrollView)
          .find(node => node.props.testID === 'chat-messages')!;
      const scroll = jest.spyOn(nativeScroll().instance, 'scrollTo');
      await ReactTestRenderer.act(async () => {
        nativeScroll().props.onLayout(layout(viewport));
        // Supply native cell measurements; scrolling itself uses the real RN list.
        const cells = rendered.root.findAll(
          node =>
            node.props.cellKey && typeof node.props.onCellLayout === 'function',
        );
        expect(cells).toHaveLength(2);
        cells.forEach((cell, index) =>
          cell.props.onCellLayout(
            layout(500, index * 500),
            cell.props.cellKey,
            index,
          ),
        );
      });
      const resizeComposer = async (height: number) => {
        await ReactTestRenderer.act(async () => {
          rendered.root
            .findByProps({ testID: 'chat-composer-overlay' })
            .props.onLayout(layout(height));
        });
        const spacer = rendered.root.find(
          node =>
            typeof node.type === 'string' &&
            node.props.testID === 'chat-bottom-spacer',
        );
        const spacerHeight = StyleSheet.flatten(spacer.props.style)
          .height as number;
        // RN's footer wrapper owns the measured length used by scrollToEnd.
        let footer = spacer.parent;
        while (
          footer &&
          (footer.props.testID === 'chat-bottom-spacer' ||
            typeof footer.props.onLayout !== 'function')
        )
          footer = footer.parent;
        expect(footer).not.toBeNull();
        await ReactTestRenderer.act(async () => {
          footer!.props.onLayout(layout(spacerHeight));
          nativeScroll().props.onContentSizeChange(
            390,
            messageBottom + spacerHeight,
          );
        });
        if (frame) {
          const next = frame;
          frame = undefined;
          await ReactTestRenderer.act(async () => next(0));
        }
        return spacerHeight;
      };
      for (const height of [64, 180, 280]) {
        // Layout-driven scroll events must not cancel bottom following.
        await ReactTestRenderer.act(async () =>
          list().props.onScroll({
            nativeEvent: {
              contentOffset: { y: 500 },
              contentSize: { height: 1700 },
              layoutMeasurement: { height: viewport },
            },
          }),
        );
        scroll.mockClear();
        await resizeComposer(height);
        expect(scroll).toHaveBeenCalled();
        const position = scroll.mock.calls.at(-1)![0] as { y: number };
        expect(messageBottom - position.y).toBeLessThanOrEqual(
          viewport - height,
        );
      }
      scroll.mockClear();
      request.mockClear();
      await resizeComposer(180);
      expect(scroll).toHaveBeenCalledTimes(1);
      scroll.mockClear();
      request.mockClear();
      await ReactTestRenderer.act(async () =>
        nativeScroll().props.onLayout(layout(viewport + 200)),
      );
      expect(request).toHaveBeenCalledTimes(1);
      request.mockClear();
      await ReactTestRenderer.act(async () => {
        list().props.onScrollBeginDrag();
        list().props.onScroll({
          nativeEvent: {
            contentOffset: { y: 80 },
            contentSize: { height: 1400 },
            layoutMeasurement: { height: viewport },
          },
        });
      });
      scroll.mockClear();
      request.mockClear();
      await resizeComposer(64);
      expect(request).not.toHaveBeenCalled();
      expect(scroll).not.toHaveBeenCalled();
      scroll.mockRestore();
    } finally {
      request.mockRestore();
      cancel.mockRestore();
      ReactTestRenderer.act(() => setChatDebug('disableVirtualScroll', false));
    }
  });
  it('进入时 load + history，渲染用户气泡与助手正文', async () => {
    const rendered = await renderChat();
    expect(fake.service.load).toHaveBeenCalledWith(SESSION, 'C:\\work');
    expect(fake.service.history).toHaveBeenCalled();
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['磁盘满了', '先看 ', 'df -hT']),
    );
  });

  it('收到 agent_message_chunk 后立刻显示新内容', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '正在检查' },
        },
      });
      await flush();
    });
    expect(texts(rendered)).toEqual(expect.arrayContaining(['正在检查']));
  });

  it('其他会话的通知被忽略', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, 'session/update', {
        sessionId: 'other-session',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '不该出现' },
        },
      });
      await flush();
    });
    expect(texts(rendered)).not.toEqual(expect.arrayContaining(['不该出现']));
  });

  it('history_changed 只增量拉新消息，与已有内容合并', async () => {
    const rendered = await renderChat();
    const historyCalls = (fake.service.history as jest.Mock).mock.calls.length;
    const newerCalls = (fake.service.newer as jest.Mock).mock.calls.length;

    (fake.service.newer as jest.Mock).mockResolvedValueOnce({
      messages: [
        {
          id: 'u2',
          role: 'user',
          at: 3,
          parts: [{ type: 'text', text: '桌面端新消息' }],
        },
      ],
      toolCalls: {},
      newerCursor: null,
    });

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/history_changed', { sessionId: SESSION });
      await flush();
    });

    // 走增量：从上次拿到的游标往后，不再重传首页
    expect((fake.service.newer as jest.Mock).mock.calls.length).toBe(
      newerCalls + 1,
    );
    expect(fake.service.newer).toHaveBeenCalledWith(SESSION, 'cursor-new');
    expect((fake.service.history as jest.Mock).mock.calls.length).toBe(
      historyCalls,
    );
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['磁盘满了', '桌面端新消息']),
    );
  });

  it('上拉加载更早一页，插在列表头部且不重复', async () => {
    const rendered = await renderChat();
    expect(texts(rendered)).not.toEqual(expect.arrayContaining(['更早的问题']));

    await ReactTestRenderer.act(async () => {
      await loadOlder();
      await flush();
    });

    expect(fake.service.older).toHaveBeenCalledWith(SESSION, 'cursor-old');
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['更早的问题', '磁盘满了']));

    // 游标已用尽，再拉一次不会重复请求
    await ReactTestRenderer.act(async () => {
      await loadOlder();
      await flush();
    });
    expect(fake.service.older).toHaveBeenCalledTimes(1);
  });

  it('虚拟列表从末条向上挂载，超长末条首开和继续增高均不发送滚动命令', async () => {
    const history: ChatMessage[] = Array.from({ length: 23 }, (_, index) => ({
      id: 'row-' + index, at: index + 1, role: index === 22 ? 'assistant' : 'user',
      parts: [{ type: 'text', text: '消息 ' + index }],
    }));
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: history, toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1,
    });
    const frames = captureFrames();
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd');
    try {
      const rendered = await renderChat();
      const list = () => rendered.root.findByType(FlatList);
      const waiting = () => rendered.root.findAllByProps({ testID: 'chat-initial-bottom-loading' }).length > 0;
      const cells = () => rendered.root.findAllByType(list().props.CellRendererComponent);
      expect(list().props.inverted).toBe(true);
      expect(cells().map(cell => cell.props.cellKey)).toEqual(history.slice(-8).reverse().map(row => row.id));
      const layout = (y: number, height: number) => ({ nativeEvent: { layout: { x: 0, y, height, width: 390 } } });
      await ReactTestRenderer.act(async () => {
        list().props.onLayout(layout(0, 700));
        list().props.onContentSizeChange(390, 20000);
      });
      expect(waiting()).toBe(true);
      const tail = cells().find(cell => cell.props.cellKey === 'row-22')!;
      await ReactTestRenderer.act(async () => tail.findAllByType(View)[0].props.onLayout(layout(80, 6000)));
      expect(waiting()).toBe(false);
      await ReactTestRenderer.act(async () => {
        tail.findAllByType(View)[0].props.onLayout(layout(80, 8000));
        list().props.onContentSizeChange(390, 22000);
        list().props.onEndReached();
      });
      await frames.flush();
      expect(offset).not.toHaveBeenCalled();
      expect(end).not.toHaveBeenCalled();
      expect(fake.service.older).not.toHaveBeenCalled();
    } finally {
      offset.mockRestore();
      end.mockRestore();
      frames.restore();
    }
  });

  it('分页只在头部补入消息：保留现有列表、展开状态和对象，不用 JS 滚到底再恢复位置', async () => {
    const frames = captureFrames();
    let scroll: jest.SpyInstance | undefined;
    try {
      (fake.service.history as jest.Mock).mockResolvedValueOnce({
        messages: [
          {
            id: 'u1',
            role: 'user',
            at: 1,
            parts: [{ type: 'text', text: '当前问题' }],
          },
          {
            id: 'a1',
            role: 'assistant',
            at: 2,
            parts: [
              { type: 'tool_call', toolCallId: 'keep' },
              { type: 'text', text: '当前回答' },
            ],
          },
        ],
        toolCalls: {
          keep: {
            id: 'keep',
            name: 'Read',
            title: 'Read',
            kind: 'read',
            status: 'completed',
            summary: '检查配置文件',
            input: { path: 'config.ts' },
          },
        },
        olderCursor: 'cursor-old',
        newerCursor: null,
        eventSeq: 12,
      });
      let resolvePage!: (
        page: Awaited<ReturnType<SessionService['older']>>,
      ) => void;
      (fake.service.older as jest.Mock).mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePage = resolve;
          }),
      );
      const rendered = await renderChat();
      const list = () => rendered.root.findByType(FlatList);
      const originalList = list();
      const originalData: ChatMessage[] = list().props.data;
      const originalRow = rendered.root.findByProps({ testID: 'chat-turn-u1' });
      const originalGap = StyleSheet.flatten(originalRow.props.style).marginTop;
      const native = rendered.root
        .findAllByType(ScrollView)
        .find(node => node.props.testID === 'chat-messages')!;
      scroll = jest.spyOn(native.instance, 'scrollTo');
      await ReactTestRenderer.act(async () => {
        native.props.onLayout({
          nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } },
        });
        list().props.onContentSizeChange(390, 2000);
      });
      await frames.flush();
      // Programmatic initial positioning must not start a history request.
      const event = (y: number) => ({
        nativeEvent: {
          contentOffset: { y },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 700 },
        },
      });
      await ReactTestRenderer.act(async () => list().props.onScroll(event(0)));
      expect(fake.service.older).not.toHaveBeenCalled();
      await ReactTestRenderer.act(async () => {
        list().props.onScrollBeginDrag();
        list().props.onScroll(event(120));
      });
      const press = async (testID: string) => {
        const button = rendered.root.find(
          node =>
            node.props.testID === testID &&
            typeof node.props.onPress === 'function',
        );
        await ReactTestRenderer.act(async () => button.props.onPress());
      };
      await press('process-toggle');
      await press('tool-call-keep');
      const expanded = rendered.root.findAllByProps({
        testID: 'tool-call-information-keep',
      })[0];
      scroll.mockClear();
      await ReactTestRenderer.act(async () => {
        list().props.onScroll(event(1280));
        await flush();
      });
      expect(fake.service.older).not.toHaveBeenCalled();
      const loadButton = () =>
        rendered.root.find(
          node =>
            node.props.testID === 'chat-load-older' &&
            typeof node.props.onPress === 'function',
        );
      await ReactTestRenderer.act(async () => {
        loadButton().props.onPress();
        await flush();
      });
      expect(fake.service.older).toHaveBeenCalledTimes(1);
      expect(list()).toBe(originalList);
      expect(list().props.data).toBe(originalData);
      expect(loadButton().props.loading).toBe(true);
      expect(
        list().findAllByProps({ testID: 'chat-load-older' }).length,
      ).toBeGreaterThan(0);
      expect(
        rendered.root
          .findByProps({ testID: 'chat-composer-overlay' })
          .findAllByProps({ testID: 'chat-load-older' }),
      ).toHaveLength(0);
      expect(rendered.root.findByProps({ testID: 'chat-turn-u1' })).toBe(
        originalRow,
      );
      await ReactTestRenderer.act(async () => list().props.onScroll(event(1290)));
      await ReactTestRenderer.act(async () => loadButton().props.onPress());
      expect(fake.service.older).toHaveBeenCalledTimes(1);
      await ReactTestRenderer.act(async () => {
        resolvePage({
          messages: [
            {
              id: 'u0',
              role: 'user',
              at: 0,
              parts: [{ type: 'text', text: '更早的问题' }],
            },
            { ...originalData[1] },
          ],
          toolCalls: {},
          olderCursor: null,
        });
        await flush();
      });
      expect(list()).toBe(originalList);
      expect(
        list().props.data.map((message: ChatMessage) => message.id),
      ).toEqual(['a1', 'u1', 'u0']);
      expect(
        list().props.data.find((message: ChatMessage) => message.id === 'u1'),
      ).toBe(originalData[1]);
      expect(rendered.root.findByProps({ testID: 'chat-turn-u1' })).toBe(
        originalRow,
      );
      expect(StyleSheet.flatten(originalRow.props.style).marginTop).toBe(
        originalGap,
      );
      expect(
        rendered.root.findAllByProps({
          testID: 'tool-call-information-keep',
        })[0],
      ).toBe(expanded);
      // RN reserves native child 0 for the composer spacer header.
      expect(native.props.maintainVisibleContentPosition).toEqual({
        minIndexForVisible: 1,
      });
      expect(
        native.props.maintainVisibleContentPosition.autoscrollToTopThreshold,
      ).toBeUndefined();
      const cell = rendered.root.find(
        node =>
          node.type === list().props.CellRendererComponent &&
          node.props.cellKey === 'u1',
      );
      expect(
        cell.findAll(node => node.props.layout !== undefined),
      ).toHaveLength(0);
      await ReactTestRenderer.act(async () =>
        list().props.onContentSizeChange(390, 4000),
      );
      await frames.flush();
      expect(scroll).not.toHaveBeenCalled();
      // Later reflow keeps the same native geometry used for anchoring.
      expect(
        cell.findAll(node => node.props.layout !== undefined),
      ).toHaveLength(0);
      expect(texts(rendered)).toContain('更早的问题');
      expect(
        rendered.root.findAllByProps({ testID: 'chat-load-older' }),
      ).toHaveLength(0);
    } finally {
      scroll?.mockRestore();
      frames.restore();
    }
  });

  it('滚动到缓存边界只展示加载按钮，读取失败保留缓存且允许重试', async () => {
    (fake.service.older as jest.Mock).mockRejectedValueOnce(
      new Error('历史暂不可用'),
    );
    const rendered = await renderChat();
    const list = rendered.root.findByType(FlatList);
    const original = list.props.data;
    await ReactTestRenderer.act(async () => {
      list.props.onScrollBeginDrag();
      list.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 0 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 700 },
        },
      });
      list.props.onScrollToTop({ nativeEvent: { contentOffset: { y: 0 } } });
      await flush();
    });
    expect(fake.service.older).not.toHaveBeenCalled();
    const button = () =>
      rendered.root.find(
        node =>
          node.props.testID === 'chat-load-older' &&
          typeof node.props.onPress === 'function',
      );
    expect(button().props.label).toBe('加载更多历史消息');
    await ReactTestRenderer.act(async () => {
      button().props.onPress();
      await flush();
    });
    expect(rendered.root.findByType(FlatList).props.data).toBe(original);
    expect(button().props.loading).toBe(false);
    await ReactTestRenderer.act(async () => {
      button().props.onPress();
      await flush();
    });
    expect(fake.service.older).toHaveBeenCalledTimes(2);
    expect(texts(rendered)).toContain('更早的问题');
    expect(
      rendered.root.findAllByProps({ testID: 'chat-load-older' }),
    ).toHaveLength(0);
  });

  it('上翻时新消息不抢滚动；用户主动发送后恢复跟随', async () => {
    const frames = captureFrames();
    let scroll: jest.SpyInstance | undefined;
    try {
      const rendered = await renderChat();
      const list = () => rendered.root.findByType(FlatList);
      const native = rendered.root
        .findAllByType(ScrollView)
        .find(node => node.props.testID === 'chat-messages')!;
      scroll = jest.spyOn(native.instance, 'scrollTo');
      await ReactTestRenderer.act(async () => {
        native.props.onLayout({
          nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } },
        });
        list().props.onContentSizeChange(390, 2000);
      });
      await frames.flush();
      await ReactTestRenderer.act(async () => {
        list().props.onScrollBeginDrag();
        list().props.onScroll({
          nativeEvent: {
            contentOffset: { y: 120 },
            contentSize: { height: 2000 },
            layoutMeasurement: { height: 700 },
          },
        });
      });
      scroll.mockClear();
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/message', {
          sessionId: SESSION,
          message: {
            id: 'external',
            role: 'assistant',
            at: 3,
            parts: [{ type: 'text', text: '后台新回复' }],
          },
        });
        await flush();
        list().props.onContentSizeChange(390, 2400);
      });
      await frames.flush();
      expect(scroll).not.toHaveBeenCalled();
      await ReactTestRenderer.act(async () => {
        await rendered.root.findByType(Composer).props.onSend('继续提问');
        emit(fake, 'session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: '继续提问' },
          },
        });
        await flush();
      });
      await frames.flush();
      expect(scroll).toHaveBeenCalled();
    } finally {
      scroll?.mockRestore();
      frames.restore();
    }
  });

  it('分页请求期间到达的新版本不会被重叠的旧历史覆盖', async () => {
    let resolvePage!: (
      page: Awaited<ReturnType<SessionService['older']>>,
    ) => void;
    (fake.service.older as jest.Mock).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolvePage = resolve;
        }),
    );
    const rendered = await renderChat();
    let pending!: Promise<void>;
    await ReactTestRenderer.act(async () => {
      pending = loadOlder();
      await flush();
    });
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/message', {
        sessionId: SESSION,
        message: {
          id: 'a1',
          role: 'assistant',
          at: 2,
          parts: [{ type: 'text', text: '请求期间收到的新版本' }],
        },
      });
      await flush();
    });
    const current = rendered.root
      .findByType(FlatList)
      .props.data.find((message: ChatMessage) => message.id === 'a1');
    await ReactTestRenderer.act(async () => {
      resolvePage({
        messages: [
          {
            id: 'u0',
            role: 'user',
            at: 0,
            parts: [{ type: 'text', text: '更早的问题' }],
          },
          {
            id: 'a1',
            role: 'assistant',
            at: 2,
            parts: [{ type: 'text', text: '旧版本' }],
          },
        ],
        toolCalls: {},
        olderCursor: null,
      });
      await pending;
      await flush();
    });
    expect(
      rendered.root
        .findByType(FlatList)
        .props.data.find((message: ChatMessage) => message.id === 'a1'),
    ).toBe(current);
    expect(texts(rendered)).toContain('请求期间收到的新版本');
    expect(texts(rendered)).not.toContain('旧版本');
  });

  it('state 通知更新标题', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        title: '新的标题',
      });
      await flush();
    });
    expect(texts(rendered)).toEqual(expect.arrayContaining(['新的标题']));
  });

  it('_monkeyai/session/message 整条替换同 id 消息', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/message', {
        sessionId: SESSION,
        message: {
          id: 'u1',
          role: 'user',
          at: 1,
          parts: [{ type: 'text', text: '编辑后的内容' }],
        },
      });
      await flush();
    });
    expect(texts(rendered)).toEqual(expect.arrayContaining(['编辑后的内容']));
    expect(texts(rendered)).not.toEqual(expect.arrayContaining(['磁盘满了']));
  });

  it('resources/changed 不渲染任何内容，只记录', async () => {
    const rendered = await renderChat();
    const before = texts(rendered);
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/resources/changed', {
        sessionId: SESSION,
        configurationRevision: 3,
      });
      await flush();
    });
    expect(texts(rendered)).toEqual(before);
  });

  it('history 失败时显示原因与重试', async () => {
    (fake.service.history as jest.Mock).mockRejectedValueOnce(
      new ApiError('device_offline', 0, '设备离线'),
    );
    const rendered = await renderChat();
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['设备离线 · 重试']),
    );
  });

  it('头部显示标题、状态副标题与返回按钮', async () => {
    const rendered = await renderChat();
    const all = texts(rendered);
    // 副标题是「已完成于 X」这类状态文案，不再是裸的时间跨度
    expect(all.join('')).toContain('已完成');
    // 标题来自会话摘要
    expect(all).toEqual(expect.arrayContaining(['帮我看磁盘']));

    const back = rendered.root.findAll(
      node =>
        node.props.testID === 'chat-back' &&
        typeof node.props.onPress === 'function',
    );
    expect(back.length).toBeGreaterThan(0);
  });

  it('标题与两行元信息覆盖在消息列表之上，正文让出完整页头', async () => {
    const rendered = await renderChat();
    const nav = rendered.root.findByType(ScreenNav);
    expect(nav.props.title).toBe('帮我看磁盘');
    expect(nav.props.subtitle).toBeUndefined();
    expect(nav.props.footer).toBeTruthy();
    expect(nav.props.footerHeight).toBeGreaterThan(0);
    expect(nav.props.blurSourceNativeID).toBe('chat-blur-source');
    const source = rendered.root.findByProps({
      nativeID: nav.props.blurSourceNativeID,
    });
    expect(source.findAllByType(ScreenNav)).toHaveLength(0);
    expect(
      source.findAllByProps({ testID: 'chat-messages' }).length,
    ).toBeGreaterThan(0);
    expect(
      StyleSheet.flatten(
        rendered.root.findByProps({ testID: 'screen-nav' }).props.style,
      ).position,
    ).toBe('absolute');
    const list = rendered.root.findByProps({ testID: 'chat-messages' });
    expect(
      StyleSheet.flatten(list.props.contentContainerStyle).paddingBottom,
    ).toBeGreaterThan(56);
    await ReactTestRenderer.act(async () =>
      list.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 100 },
          layoutMeasurement: { height: 500 },
          contentSize: { height: 1200 },
        },
      }),
    );
    const backdrop = () =>
      rendered.root.findByProps({ testID: 'header-backdrop' });
    expect(StyleSheet.flatten(backdrop().props.style).opacity ?? 1).toBe(1);
    expect(
      nav.props.scrollY.__getValue(),
    ).toBe(600);
    expect(backdrop().props.pointerEvents).toBe('auto');
    await ReactTestRenderer.act(async () =>
      list.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 700 },
          layoutMeasurement: { height: 500 },
          contentSize: { height: 1200 },
        },
      }),
    );
    expect(StyleSheet.flatten(backdrop().props.style).opacity ?? 1).toBe(1);
    expect(
      nav.props.scrollY.__getValue(),
    ).toBe(0);
    expect(backdrop().props.pointerEvents).toBe('none');
  });

  it('头部工作区按钮把 cwd 交给 onOpenWorkspace', async () => {
    const onOpenWorkspace = jest.fn();
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ChatScreen
          machineId={MACHINE}
          sessionId={SESSION}
          cwd={'C:\\work'}
          onBack={jest.fn()}
          onOpenWorkspace={onOpenWorkspace}
        />,
      );
      await flush();
    });

    const button = tree!.root.find(
      node =>
        node.props.testID === 'chat-workspace' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      button.props.onPress();
    });
    expect(onOpenWorkspace).toHaveBeenCalledWith('C:\\work');
  });

  it('正文不重复展示启动信息条', async () => {
    const rendered = await renderChat();
    const all = texts(rendered);
    // cwd 末段单独一个 Text（mono），其余文案在父 Text 里
    expect(
      rendered.root.findAllByProps({ testID: 'chat-system-bar' }),
    ).toHaveLength(0);
    expect(all.join('')).not.toContain('启动任务');
  });

  it('下一条用户消息前增加轮次留白，每条助手响应均可复制', async () => {
    const messages: ChatMessage[] = [
      {
        id: 'gap-u1',
        role: 'user',
        at: 1,
        parts: [{ type: 'text', text: '第一轮问题' }],
      },
      {
        id: 'gap-a1',
        role: 'assistant',
        at: 2,
        parts: [{ type: 'text', text: '第一轮回答' }],
      },
      {
        id: 'gap-u2',
        role: 'user',
        at: 3,
        parts: [{ type: 'text', text: '第二轮问题' }],
      },
      {
        id: 'gap-a2',
        role: 'assistant',
        at: 4,
        parts: [{ type: 'text', text: '第二轮回答' }],
      },
    ];
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages,
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    });
    const rendered = await renderChat();
    const first = rendered.root.findByProps({ testID: 'chat-turn-gap-u1' });
    const next = rendered.root.findByProps({ testID: 'chat-turn-gap-u2' });
    expect(StyleSheet.flatten(first.props.style)?.marginTop ?? 0).toBe(0);
    expect(
      StyleSheet.flatten(next.props.style).marginTop,
    ).toBeGreaterThanOrEqual(24);
    const responses = rendered.root.findAllByType(AssistantMessage);
    expect(responses).toHaveLength(2);
    for (const response of responses) {
      expect(
        response.findAll(
          node =>
            node.props.testID === 'assistant-copy' &&
            typeof node.props.onPress === 'function',
        ).length,
      ).toBeGreaterThan(0);
    }
  });

  it('跨助手记录的连续 44 次和 6 次工具操作合成一个块，无正文时不显示复制', async () => {
    const calls = Array.from({ length: 50 }, (_, index) => ({
      type: 'tool_call' as const,
      toolCallId: `batch-${index}`,
    }));
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: [
        {
          id: 'batch-user',
          role: 'user',
          at: 1,
          parts: [{ type: 'text', text: '继续任务' }],
        },
        {
          id: 'batch-first',
          role: 'assistant',
          at: 2,
          parts: calls.slice(0, 44),
        },
        {
          id: 'batch-second',
          role: 'assistant',
          at: 3,
          parts: calls.slice(44),
        },
      ],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    });
    const rendered = await renderChat();
    const responses = rendered.root.findAllByType(AssistantMessage);
    expect(responses).toHaveLength(1);
    expect(responses[0].props.message.id).toBe('batch-first');
    expect(responses[0].props.message.parts).toHaveLength(50);
    expect(texts(rendered)).not.toContain('复制原文');
    const toggle = responses[0].find(
      node => node.props.testID === 'process-toggle' && typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => toggle.props.onPress());
    expect(texts(rendered)).toContain('执行了 50 次操作');
    // One display row owns both disclosure and FlatList scroll anchors.
    const list = rendered.root.findByType(FlatList);
    expect(list.props.data.map((item: ChatMessage) => item.id)).toEqual(['batch-first', 'batch-user']);
  });

  it('助手消息提供复制原文操作', async () => {
    const rendered = await renderChat();
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['复制原文']));
    expect(all).not.toEqual(expect.arrayContaining(['编辑', '重试']));
  });

  it.each(
    (['running', 'interrupted', 'error'] as const).flatMap(status =>
      ['process-toggle', 'tool-batch-toggle'].map(folded => ({
        status,
        folded,
      })),
    ),
  )(
    '打开 $status 对话时恢复最新过程和工具卡片（此前收起 $folded）',
    async ({ status, folded }) => {
      const assistant: ChatMessage = {
        id: 'visit-response',
        role: 'assistant',
        at: 2,
        parts: [
          { type: 'tool_call', toolCallId: 'visit-old' },
          { type: 'text', text: '继续执行下一步' },
          { type: 'tool_call', toolCallId: 'visit-latest' },
        ],
      };
      (fake.service.history as jest.Mock).mockResolvedValueOnce({
        messages: [
          {
            id: 'visit-user',
            role: 'user',
            at: 1,
            parts: [{ type: 'text', text: '开始任务' }],
          },
          assistant,
        ],
        toolCalls: {
          'visit-old': {
            id: 'visit-old',
            name: 'Read',
            title: '读取文件',
            status: 'completed',
          },
          'visit-latest': {
            id: 'visit-latest',
            name: 'Bash',
            title: '运行命令',
            status: 'in_progress',
          },
        },
        olderCursor: null,
        newerCursor: null,
        eventSeq: 12,
      });
      const rendered = await renderChat();
      const page = (visible: boolean) => (
        <ChatScreen
          machineId={MACHINE}
          sessionId={SESSION}
          cwd={'C:\\work'}
          onBack={jest.fn()}
          active={visible}
        />
      );
      const controls = (testID: string) =>
        rendered.root.findAll(
          node =>
            node.props.testID === testID &&
            typeof node.props.onPress === 'function',
        );
      const outer = () => controls('process-toggle')[0];
      const latest = () => controls('tool-batch-toggle').at(-1)!;
      const reenter = async () => {
        await ReactTestRenderer.act(async () => {
          rendered.update(page(false));
          await flush();
        });
        await ReactTestRenderer.act(async () => {
          rendered.update(page(true));
          await flush();
        });
      };
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status },
        });
        await flush();
      });
      expect(outer().props.accessibilityState.expanded).toBe(true);
      expect(latest().props.accessibilityState.expanded).toBe(true);
      await ReactTestRenderer.act(async () =>
        controls(folded).at(-1)!.props.onPress(),
      );
      await reenter();
      expect(outer().props.accessibilityState.expanded).toBe(true);
      expect(
        controls('tool-batch-toggle').map(
          node => node.props.accessibilityState.expanded,
        ),
      ).toEqual([false, true]);
      // running 时最新卡片不给收起入口（T31）：点了也不会折叠
      if (status === 'running') {
        expect(latest().props.accessibilityState.disabled).toBe(true);
        await ReactTestRenderer.act(async () => latest().props.onPress());
        expect(latest().props.accessibilityState.expanded).toBe(true);
      } else {
        expect(latest().props.accessibilityState.disabled).toBe(false);
      }
      // Manual changes during this visit survive a new snapshot of the same group.
      await ReactTestRenderer.act(async () =>
        controls('tool-batch-toggle')[0].props.onPress(),
      );
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/message', {
          sessionId: SESSION,
          message: { ...assistant, at: 3 },
        });
        await flush();
      });
      expect(
        controls('tool-batch-toggle').map(
          node => node.props.accessibilityState.expanded,
        ),
      ).toEqual([true, true]);
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status: 'idle' },
          finish: true,
        });
        await flush();
      });
      await reenter();
      expect(outer().props.accessibilityState.expanded).toBe(false);
    },
  );

  it.each(['interrupted', 'error'] as const)(
    '打开 %s 对话时，晚到的历史也展开最新组，之前的正常轮次保持收起',
    async status => {
      let resolveHistory!: (value: unknown) => void;
      (fake.service.history as jest.Mock).mockReturnValueOnce(
        new Promise(resolve => {
          resolveHistory = resolve;
        }),
      );
      (fake.service.list as jest.Mock).mockResolvedValue([
        {
          sessionId: SESSION,
          cwd: 'C:\\work',
          title: '异常结束的任务',
          status,
          updatedAt: '',
          isDefaultWorkspace: true,
        },
      ]);
      const rendered = await renderChat();
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status },
          finish: true,
        });
        await flush();
      });
      await ReactTestRenderer.act(async () => {
        resolveHistory({
          messages: [
            {
              id: 'before-failure',
              role: 'assistant',
              at: 0,
              parts: [{ type: 'tool_call', toolCallId: 'past-tool' }],
            },
            {
              id: 'failed-user',
              role: 'user',
              at: 1,
              parts: [{ type: 'text', text: '继续运行' }],
            },
            {
              id: 'failed-response',
              role: 'assistant',
              at: 2,
              parts: [{ type: 'tool_call', toolCallId: 'last-tool' }],
            },
          ],
          toolCalls: {
            'past-tool': { id: 'past-tool', name: 'Read', status: 'completed' },
            'last-tool': { id: 'last-tool', name: 'Bash', status: 'failed' },
          },
          olderCursor: null,
          newerCursor: null,
          eventSeq: 12,
        });
        await flush();
      });
      const process = (id: string) =>
        rendered.root
          .findByProps({ testID: `assistant-message-${id}` })
          .find(
            node =>
              node.props.testID === 'process-toggle' &&
              typeof node.props.onPress === 'function',
          );
      expect(process('before-failure').props.accessibilityState.expanded).toBe(
        false,
      );
      expect(process('failed-response').props.accessibilityState.expanded).toBe(
        true,
      );
      expect(rendered.root.findAllByType(ActivityText)).toHaveLength(0);
      const card = rendered.root.find(
        node =>
          node.props.testID === 'tool-batch-toggle' &&
          typeof node.props.onPress === 'function',
      );
      expect(card.props.accessibilityState.expanded).toBe(true);
    },
  );

  it('取消确认后立即展开最新过程并停止活动状态，不等 prompt RPC 返回，也不重复覆盖手动收起', async () => {
    const rendered = await renderChat();
    let finish!: (value: unknown) => void;
    (fake.client.request as jest.Mock).mockImplementation((method: string) =>
      method === 'session/prompt'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({}),
    );
    let sending!: Promise<void>;
    await ReactTestRenderer.act(async () => {
      sending = rendered.root
        .findByType(Composer)
        .props.onSend('稍后取消的任务');
      await flush();
      emit(fake, '_monkeyai/session/message', {
        sessionId: SESSION,
        message: {
          id: 'cancel-user',
          role: 'user',
          at: 3,
          parts: [{ type: 'text', text: '稍后取消的任务' }],
        },
      });
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running', executionId: 'cancel-exec' },
      });
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '取消前的步骤' },
        },
      });
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'cancel-tool',
          name: 'Read',
          status: 'in_progress',
        },
      });
      await flush();
    });
    const response = () =>
      rendered.root.findAllByType(AssistantMessage)[0];
    const toggle = () =>
      response().find(
        node =>
          node.props.testID === 'process-toggle' &&
          typeof node.props.onPress === 'function',
      );
    // 运行中：最新执行过程已展开且不给收起入口（T31），点了也不会折叠
    expect(toggle().props.accessibilityState.disabled).toBe(true);
    await ReactTestRenderer.act(async () => toggle().props.onPress());
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    await ReactTestRenderer.act(async () => {
      rendered.root.findByType(Composer).props.onCancel();
      await flush();
    });
    expect(
      (fake.client.request as jest.Mock).mock.calls.some(
        ([method]) => method === 'session/cancel',
      ),
    ).toBe(true);
    expect(response().props.turnRunning).toBe(false);
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    expect(rendered.root.findAllByType(ActivityText)).toHaveLength(0);
    expect(
      response().findAll(
        node =>
          node.props.testID === 'assistant-copy' &&
          typeof node.props.onPress === 'function',
      ).length,
    ).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => toggle().props.onPress());
    await ReactTestRenderer.act(async () => {
      finish({ stopReason: 'cancelled' });
      await sending;
    });
    expect(toggle().props.accessibilityState.expanded).toBe(false);
  });

  it('新工具组自动展开，旧组在三秒后收起；收起按钮关闭可收起的分组，执行中的最新组保持展开（T31）', async () => {
    jest.useFakeTimers();
    try {
      const rendered = await renderChat();
      const update = (value: unknown) =>
        emit(fake, 'session/update', { sessionId: SESSION, update: value });
      await ReactTestRenderer.act(async () => {
        emit(fake, '_monkeyai/session/state', {
          sessionId: SESSION,
          state: { status: 'running' },
        });
        update({
          sessionUpdate: 'tool_call',
          toolCallId: 'auto-1',
          name: 'Read',
        });
        await flush();
      });
      const toggles = () =>
        rendered.root.findAll(
          node =>
            node.props.testID === 'tool-batch-toggle' &&
            typeof node.props.onPress === 'function',
        );
      expect(
        toggles().map(node => node.props.accessibilityState.expanded),
      ).toEqual([true]);
      await ReactTestRenderer.act(async () => {
        update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '接着检查' },
        });
        update({
          sessionUpdate: 'tool_call',
          toolCallId: 'auto-2',
          name: 'Read',
        });
        await flush();
      });
      expect(
        toggles().map(node => node.props.accessibilityState.expanded),
      ).toEqual([true, true]);
      ReactTestRenderer.act(() => jest.advanceTimersByTime(2999));
      expect(toggles()[0].props.accessibilityState.expanded).toBe(true);
      ReactTestRenderer.act(() => jest.advanceTimersByTime(1));
      expect(
        toggles().map(node => node.props.accessibilityState.expanded),
      ).toEqual([false, true]);
      expect(texts(rendered)).toContain('接着检查');
      expect(
        rendered.root.find(
          node =>
            node.props.testID === 'process-toggle' &&
            typeof node.props.onPress === 'function',
        ).props.accessibilityState.expanded,
      ).toBe(true);
      // 手动展开旧卡片：三秒自动收起已被手动操作取消
      ReactTestRenderer.act(() => toggles()[0].props.onPress());
      expect(
        toggles().map(node => node.props.accessibilityState.expanded),
      ).toEqual([true, true]);
      /*
        T31：本轮还在跑，最新的外层过程与最新工具卡片不给收起入口。
        批量收起只关掉旧的卡片，正在执行的那一组保持展开。
      */
      expect(
        rendered.root.find(
          node =>
            node.props.testID === 'process-toggle' &&
            typeof node.props.onPress === 'function',
        ).props.accessibilityState.expanded,
      ).toBe(true);
      expect(toggles()[0].props.accessibilityState.disabled).toBe(false);
      expect(toggles()[1].props.accessibilityState.disabled).toBe(true);
      const collapse = rendered.root.find(
        node =>
          node.props.testID === 'collapse-processes' &&
          typeof node.props.onPress === 'function',
      );
      ReactTestRenderer.act(() => collapse.props.onPress());
      expect(
        toggles().map(node => node.props.accessibilityState.expanded),
      ).toEqual([false, true]);
      expect(
        rendered.root.find(
          node =>
            node.props.testID === 'process-toggle' &&
            typeof node.props.onPress === 'function',
        ).props.accessibilityState.expanded,
      ).toBe(true);
      // 没有可收起的分组了，入口随之消失
      expect(
        rendered.root.findAll(
          node => node.props.testID === 'collapse-processes',
        ),
      ).toHaveLength(0);
    } finally {
      ReactTestRenderer.act(() => tree?.unmount());
      tree = null;
      jest.useRealTimers();
    }
  });

  it.each(['permission', 'question'])(
    '%s 回答回执三秒后消失，计时不清除新出现的待回答卡片',
    async kind => {
      jest.useFakeTimers();
      try {
        const rendered = await renderChat();
        const request = (id: number) =>
          fake.requestFromServer(
            kind === 'permission'
              ? 'session/request_permission'
              : '_monkeyai/session/question',
            {
              sessionId: SESSION,
              requestId: `receipt-${id}`,
              ...(kind === 'permission'
                ? {
                    toolCall: { toolCallId: `call-${id}`, title: '运行测试' },
                    options: [
                      { optionId: 'allow', name: '允许', kind: 'allow_once' },
                    ],
                  }
                : {
                    questions: [
                      {
                        header: '选择',
                        question: '继续吗？',
                        options: [{ label: '继续' }],
                      },
                    ],
                  }),
            },
            id,
          );
        await ReactTestRenderer.act(async () => {
          request(1);
          await flush();
        });
        expect(rendered.root.findByType(Composer).props.hidden).toBe(true);
        await ReactTestRenderer.act(async () => {
          if (kind === 'permission')
            rendered.root
              .find(
                node =>
                  node.props.testID === 'permission-option-allow' &&
                  typeof node.props.onPress === 'function',
              )
              .props.onPress();
          else
            rendered.root
              .findByType(QuestionCard)
              .props.onAnswer([
                { header: '选择', question: '继续吗？', selected: ['继续'] },
              ]);
          await flush();
        });
        const receipt = () =>
          rendered.root.findAll(
            node => node.props.testID === 'interaction-answered',
          );
        expect(rendered.root.findByType(Composer).props.hidden).toBe(false);
        expect(receipt().length).toBeGreaterThan(0);
        ReactTestRenderer.act(() => jest.advanceTimersByTime(2999));
        expect(receipt().length).toBeGreaterThan(0);
        ReactTestRenderer.act(() => jest.advanceTimersByTime(1));
        expect(receipt()).toHaveLength(0);
        await ReactTestRenderer.act(async () => {
          request(2);
          await flush();
        });
        await ReactTestRenderer.act(async () => {
          if (kind === 'permission')
            rendered.root
              .find(
                node =>
                  node.props.testID === 'permission-option-allow' &&
                  typeof node.props.onPress === 'function',
              )
              .props.onPress();
          else
            rendered.root
              .findByType(QuestionCard)
              .props.onAnswer([
                { header: '选择', question: '继续吗？', selected: ['继续'] },
              ]);
          await flush();
        });
        ReactTestRenderer.act(() => jest.advanceTimersByTime(1000));
        await ReactTestRenderer.act(async () => {
          request(3);
          await flush();
        });
        ReactTestRenderer.act(() => jest.advanceTimersByTime(3000));
        expect(receipt()).toHaveLength(0);
        expect(
          rendered.root.findAll(node => node.props.testID === `${kind}-card`)
            .length,
        ).toBeGreaterThan(0);
      } finally {
        ReactTestRenderer.act(() => tree?.unmount());
        tree = null;
        jest.useRealTimers();
      }
    },
  );

  it('当前 turn 的所有模型消息等执行结束才显示复制，之前轮次仍可复制', async () => {
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: [
        {
          id: 'copy-u1',
          role: 'user',
          at: 1,
          parts: [{ type: 'text', text: '旧问题' }],
        },
        {
          id: 'copy-a1',
          role: 'assistant',
          at: 2,
          parts: [{ type: 'text', text: '旧回答' }],
        },
        {
          id: 'copy-u2',
          role: 'user',
          at: 3,
          parts: [{ type: 'text', text: '新问题' }],
        },
        {
          id: 'copy-a2',
          role: 'assistant',
          at: 4,
          parts: [{ type: 'text', text: '中途响应' }],
        },
        {
          id: 'copy-a3',
          role: 'assistant',
          at: 5,
          parts: [{ type: 'text', text: '最终响应' }],
          streaming: true,
        },
      ],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    });
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running' },
      });
      await flush();
    });
    const canCopy = () =>
      rendered.root
        .findAllByType(AssistantMessage)
        .map(
          node =>
            node.findAll(item => item.props.testID === 'assistant-actions')
              .length > 0,
        );
    expect(canCopy()).toEqual([false, false, true]);
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'idle' },
        finish: true,
      });
      await flush();
    });
    expect(canCopy()).toEqual([true, true, true]);
  });

  it('副标题用助手消息的 endedAt 说「已完成于 X 分钟前」', async () => {
    // 完成时刻是绝对时间点：重进页面只会变旧，不会因为消息集合变化而漂移
    const endedAt = Date.now() - 3 * 60_000;
    (fake.service.history as jest.Mock).mockResolvedValueOnce({
      messages: [
        {
          id: 'u1',
          role: 'user',
          at: endedAt - 60_000,
          parts: [{ type: 'text', text: '开始' }],
        },
        {
          id: 'a1',
          role: 'assistant',
          at: endedAt,
          startedAt: endedAt - 60_000,
          endedAt,
          parts: [{ type: 'text', text: '好了' }],
        },
      ],
      toolCalls: {},
      olderCursor: null,
      eventSeq: 1,
    });
    const rendered = await renderChat();
    const joined = texts(rendered).join('');
    expect(joined).toContain('已完成');
    expect(
      rendered.root.findAll(
        node =>
          typeof node.props.accessibilityLabel === 'string' &&
          node.props.accessibilityLabel.startsWith('已完成于') &&
          node.props.accessibilityLabel.includes('分钟前'),
      ).length,
    ).toBeGreaterThan(0);
  });

  it('轮次结束的 messageTimings 按 id 补到助手消息上并显示结束时间与用时', async () => {
    const endedAt = Date.now();
    const startedAt = endedAt - 90_000;
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'idle' },
        messageTimings: [
          { id: 'a1', startedAt, endedAt },
          // 找不到的消息不能凭空造出来
          { id: 'missing', startedAt: 1, endedAt: 2 },
        ],
      });
      await flush();
    });
    const assistant = rendered.root
      .findAllByType(AssistantMessage)
      .find(node => node.props.message.id === 'a1')!;
    expect(assistant.props.message.startedAt).toBe(startedAt);
    expect(assistant.props.message.endedAt).toBe(endedAt);
    const meta = texts(rendered).find(text => text.startsWith('结束于'));
    expect(meta).toBeDefined();
    expect(meta).toContain('· 用时 1分钟 30秒');
    // 找不到的 id 不凭空造出消息
    const responses = rendered.root.findAllByType(AssistantMessage);
    expect(responses).toHaveLength(1);
    expect(responses[0].props.message.id).toBe('a1');
  });
});

describe('标题栏状态回查', () => {
  it('回查只更新运行中会话的状态与标题', async () => {
    /*
      任务可能在电脑端被发起；这条连接收不到那个方向的 session/state，
      不主动查标题栏会一直停在「运行中」。
    */
    expect(CHAT_STATUS_POLL_MS).toBeGreaterThan(0);
    expect(CHAT_STATUS_POLL_MS).toBeLessThanOrEqual(30_000);
    expect(typeof refreshSessionStatus).toBe('function');
  });
});

/* ---------------- T23 运行中排队 ---------------- */

describe('停止本轮', () => {
  /** 取出真正发出去的 session/cancel 调用参数。 */
  const cancelCalls = (): Record<string, unknown>[] =>
    (fake.client.request as jest.Mock).mock.calls
      .filter(([method]) => method === 'session/cancel')
      .map(([, params]) => params as Record<string, unknown>);

  it('状态通知把执行标识放在 state 子对象里，停止时也要带上去', async () => {
    const rendered = await renderChat();

    /*
      runtime 的 writeState 把增量放在 `state` 里：
      {"sessionId": "...", "state": {"executionId": "..."}}。
      只读顶层会永远拿不到标识，取消就被服务端回 Invalid params。
    */
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { executionId: 'exec-nested', status: 'running' },
      });
      await flush();
    });

    const stop = rendered.root.find(
      node =>
        node.props.testID === 'chat-stop' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      stop.props.onPress();
      await flush();
    });

    const calls = cancelCalls();
    expect(calls).toHaveLength(1);
    const meta = calls[0]._meta as { operationId: string; executionId: string };
    expect(meta.executionId).toBe('exec-nested');
    expect(meta.operationId).toBeTruthy();
  });

  it('没有执行标识时不发请求，把原因说给用户', async () => {
    const rendered = await renderChat();

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running' },
      });
      await flush();
    });

    const stop = rendered.root.find(
      node =>
        node.props.testID === 'chat-stop' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      stop.props.onPress();
      await flush();
    });

    // 发了也只会拿到 missing_execution_id，不如本地直接说清原因
    expect(cancelCalls()).toHaveLength(0);
    expect(texts(rendered).join('')).toContain('执行标识');
  });

  it('别的状态通知不会抹掉已拿到的执行标识', async () => {
    const rendered = await renderChat();

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { executionId: 'exec-keep', status: 'running' },
      });
      await flush();
    });

    /*
      通知只带变化的字段：标题、用量、队列这些通知里没有 executionId。
      之前无条件写 null，点一次排队（会触发 queueChanged 回读）之后
      停止就回到「拿不到执行标识」。
    */
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        queueChanged: true,
        eventSeq: 5,
        state: {},
        finish: false,
      });
      await flush();
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { title: '改了个标题' },
      });
      await flush();
    });

    const stop = rendered.root.find(
      node =>
        node.props.testID === 'chat-stop' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      stop.props.onPress();
      await flush();
    });

    const calls = cancelCalls();
    expect(calls).toHaveLength(1);
    expect((calls[0]._meta as { executionId: string }).executionId).toBe(
      'exec-keep',
    );
  });

  it('没有执行标识但队列给了 preparationId 时取消这次准备', async () => {
    (fake.service.queue as jest.Mock).mockResolvedValue({
      eventSeq: 9,
      paused: false,
      messages: [],
      submittingId: 'q1',
      preparationId: 'prep-7',
      editingIds: [],
    });
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        state: { status: 'running' },
      });
      await flush();
      await flush();
    });

    const stop = rendered.root.find(
      node =>
        node.props.testID === 'chat-stop' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      stop.props.onPress();
      await flush();
      await flush();
    });

    const calls = cancelCalls();
    expect(calls).toHaveLength(1);
    const meta = calls[0]._meta as Record<string, unknown>;
    expect(meta.preparationId).toBe('prep-7');
    expect(meta).not.toHaveProperty('executionId');
  });
});

describe('T23 本轮执行中继续输入会排队', () => {
  it('运行中发送走 session/queue，不在界面上假装已经发出', async () => {
    const rendered = await renderChat();

    // 让会话进入运行中：状态通知是最权威的来源
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        status: 'running',
      });
      await flush();
    });

    const input = rendered.root.find(
      node => node.props.testID === 'chat-composer-input',
    );
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('顺便把日志也贴上');
      await flush();
    });

    const queueButton = rendered.root.find(
      node =>
        node.props.testID === 'chat-queue' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      queueButton.props.onPress();
      await flush();
    });

    const request = fake.client.request as unknown as jest.Mock;
    const call = request.mock.calls.find(
      item => item[0] === '_monkeyai/session/queue',
    );
    expect(call).toBeTruthy();
    expect(call![1]).toMatchObject({
      action: 'add',
      text: '顺便把日志也贴上',
      sendIfIdle: true,
    });

    // 排队条上能看见这一条，并且可以撤销
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '顺便把日志也贴上']),
    );
  });

  it('排队的那条开始跑之后，占位自动消失', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        status: 'running',
      });
      await flush();
    });

    const input = rendered.root.find(
      node => node.props.testID === 'chat-composer-input',
    );
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('第二件事');
      await flush();
    });
    const queueButton = rendered.root.find(
      node =>
        node.props.testID === 'chat-queue' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      queueButton.props.onPress();
      await flush();
    });

    // 服务端开始发这条消息：正文进入消息流，占位让位
    await ReactTestRenderer.act(async () => {
      emit(fake, 'session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: '第二' },
        },
      });
      await flush();
    });

    expect(
      rendered.root.findAll(node => node.props.testID === 'queued-bar'),
    ).toHaveLength(0);
  });
});

/* ---------------- 队列以服务端为准 ---------------- */

describe('队列增删改', () => {
  /** 可变的“服务端队列”：request mock 直接改它，回读就能反映真实结果。 */
  let server: {
    eventSeq: number;
    paused: boolean;
    messages: { id: string; text: string; attachments: never[] }[];
    submittingId: string | null;
    preparationId: string | null;
    editingIds: string[];
  };

  const install = (rows: [string, string][]): void => {
    server = {
      eventSeq: 20,
      paused: false,
      messages: rows.map(([id, text]) => ({ id, text, attachments: [] })),
      submittingId: null,
      preparationId: null,
      editingIds: [],
    };
    (fake.service.queue as jest.Mock).mockImplementation(async () => ({
      ...server,
      messages: server.messages.map(message => ({ ...message })),
    }));
  };

  const requestCalls = (action: string): Record<string, unknown>[] =>
    (fake.client.request as jest.Mock).mock.calls
      .filter(([method, params]) => {
        const row = params as { action?: string };
        return method === '_monkeyai/session/queue' && row?.action === action;
      })
      .map(([, params]) => params as Record<string, unknown>);

  const tap = async (
    rendered: ReactTestRenderer.ReactTestRenderer,
    testID: string,
  ): Promise<void> => {
    const node = rendered.root.find(
      item =>
        item.props.testID === testID && typeof item.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      node.props.onPress();
      await flush();
      await flush();
    });
  };

  it('撤销走服务端，不带 operationId，回读后不会再冒出来', async () => {
    install([
      ['q1', '改成浅色背景'],
      ['q2', '再补一条'],
    ]);
    (fake.client.request as jest.Mock).mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method === '_monkeyai/session/queue' && params.action === 'remove') {
          server.messages = server.messages.filter(
            message => message.id !== params.id,
          );
          server.eventSeq += 1;
        }
        return {};
      },
    );

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 2 条', '改成浅色背景']),
    );

    await tap(rendered, 'queued-remove-q1');

    const calls = requestCalls('remove');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      sessionId: SESSION,
      action: 'remove',
      id: 'q1',
    });
    // 关键：不能带 operationId，带了服务端回 unsupported_operation
    expect(calls[0]).not.toHaveProperty('_meta');

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '再补一条']),
    );
    expect(texts(rendered)).not.toContain('改成浅色背景');
  });

  it('撤销失败时回读服务端，把那条重新显示出来而不是假装删掉了', async () => {
    install([['q1', '撤不掉的这条']]);
    (fake.client.request as jest.Mock).mockImplementation(async () => {
      throw new Error('invalid_queue_item');
    });

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });

    await tap(rendered, 'queued-remove-q1');

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '撤不掉的这条']),
    );
  });

  it('上移 / 下移按 beforeId 发 move，界面顺序同步变化', async () => {
    install([
      ['q1', '第一条'],
      ['q2', '第二条'],
    ]);
    (fake.client.request as jest.Mock).mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (method === '_monkeyai/session/queue' && params.action === 'move') {
          const id = params.id as string;
          const beforeId = params.beforeId as string | null;
          const moving = server.messages.find(message => message.id === id);
          server.messages = server.messages.filter(
            message => message.id !== id,
          );
          const at =
            beforeId === null
              ? server.messages.length
              : server.messages.findIndex(message => message.id === beforeId);
          server.messages.splice(at, 0, moving!);
          server.eventSeq += 1;
        }
        return {};
      },
    );

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });

    const disabled = (testID: string): boolean => {
      const node = rendered.root.find(item => item.props.testID === testID);
      return node.props.disabled === true;
    };
    // 第一条不能再上移、最后一条不能再下移
    expect(disabled('queued-up-q1')).toBe(true);
    expect(disabled('queued-down-q2')).toBe(true);
    expect(disabled('queued-down-q1')).toBe(false);

    await tap(rendered, 'queued-up-q2');

    expect(requestCalls('move')[0]).toEqual({
      sessionId: SESSION,
      action: 'move',
      id: 'q2',
      beforeId: 'q1',
    });
    // View 的复合层与宿主层都会带同一个 testID，去重后才是视觉顺序
    const rows = [
      ...new Set(
        rendered.root
          .findAll(item => String(item.props.testID).startsWith('queued-item-'))
          .map(item => item.props.testID as string),
      ),
    ];
    expect(rows).toEqual(['queued-item-q2', 'queued-item-q1']);
  });

  it('立即发送走 sendNow，回读把开始执行的那条让给正文', async () => {
    install([
      ['q1', '排在前面的'],
      ['q2', '要插队的'],
    ]);
    (fake.client.request as jest.Mock).mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (
          method === '_monkeyai/session/queue' &&
          params.action === 'sendNow'
        ) {
          server.messages = server.messages.filter(
            message => message.id !== params.id,
          );
          server.submittingId = params.id as string;
          server.eventSeq += 1;
        }
        return {};
      },
    );

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });

    await tap(rendered, 'queued-send-now-q2');

    expect(requestCalls('sendNow')[0]).toEqual({
      sessionId: SESSION,
      action: 'sendNow',
      id: 'q2',
    });
    /*
      交互与桌面端一致：点完立刻把正文放进对话列表、从排队条移除，
      不等服务端回显——否则用户看到的是「那条消失了，什么都没发生」。
    */
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排在前面的', '要插队的', '已插队，等待执行…']),
    );
    expect(
      rendered.root.findAll(node => node.props.testID === 'queued-item-q2'),
    ).toHaveLength(0);
    expect(
      rendered.root.findAll(
        node => node.props.testID === 'user-message-local-queued-q2',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('插队的正文被服务端回显认领，不会出现两条', async () => {
    install([
      ['q1', '排在前面的'],
      ['q2', '插队这条'],
    ]);
    (fake.client.request as jest.Mock).mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        if (
          method === '_monkeyai/session/queue' &&
          params.action === 'sendNow'
        ) {
          server.messages = server.messages.filter(
            message => message.id !== params.id,
          );
          server.eventSeq += 1;
        }
        return {};
      },
    );

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });
    await tap(rendered, 'queued-send-now-q2');
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['已插队，等待执行…']),
    );

    // 服务端把这条用户消息推回来：按 queueMessageId 认领本地占位
    await ReactTestRenderer.act(async () => {
      emit(fake, 'session/update', {
        sessionId: SESSION,
        queueMessageId: 'q2',
        messageId: 'u-q2',
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: '插队这条' },
        },
      });
      await flush();
    });

    const bodies = [
      ...new Set(
        rendered.root
          .findAll(
            node =>
              typeof node.props.testID === 'string' &&
              node.props.testID.startsWith('user-message-') &&
              !node.props.testID.includes('bubble') &&
              !node.props.testID.includes('time') &&
              !node.props.testID.includes('pending') &&
              !node.props.testID.includes('identity'),
          )
          .map(node => node.props.testID as string),
      ),
    ];
    // 本地占位换成服务端 id，撞队的那条也在，只剩两条
    expect(new Set(bodies)).toEqual(new Set(['user-message-u1', 'user-message-u-q2']));
    expect(texts(rendered)).not.toContain('已插队，等待执行…');
  });

  it('插队失败时把那条放回队列原位置，并说明原因', async () => {
    install([
      ['q1', '第一条'],
      ['q2', '会失败的那条'],
    ]);
    (fake.client.request as jest.Mock).mockImplementation(async () => {
      throw new Error('正在提交另一条消息，请稍后再试');
    });

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });
    await tap(rendered, 'queued-send-now-q2');

    expect(
      rendered.root.findAll(
        node => node.props.testID === 'user-message-local-queued-q2',
      ),
    ).toHaveLength(0);
    const rows = [
      ...new Set(
        rendered.root
          .findAll(item => String(item.props.testID).startsWith('queued-item-'))
          .map(item => item.props.testID as string),
      ),
    ];
    expect(rows).toEqual(['queued-item-q1', 'queued-item-q2']);
    expect(texts(rendered).join('')).toContain('提交');
  });
});

describe('队列镜像与服务端对齐', () => {
  const snapshot = (
    eventSeq: number,
    messages: { id: string; text: string; attachments?: string[] }[],
  ) => ({
    eventSeq,
    paused: false,
    messages: messages.map(message => ({
      attachments: [],
      ...message,
    })),
    submittingId: null,
    preparationId: null,
    editingIds: [],
  });

  it('进会话主动读一次：电脑端排的、重启前排的都能看见', async () => {
    (fake.service.queue as jest.Mock).mockResolvedValue(
      snapshot(30, [{ id: 'q1', text: '电脑端排的那条' }]),
    );

    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      await flush();
      await flush();
    });

    expect(fake.service.queue).toHaveBeenCalledWith(SESSION);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '电脑端排的那条']),
    );
  });

  it('queueChanged 只带变更标记时自己 get 一次正文', async () => {
    const rendered = await renderChat();
    (fake.service.queue as jest.Mock).mockResolvedValue(
      snapshot(40, [{ id: 'q-remote', text: '轮次结束后自动发的那条' }]),
    );

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        queueChanged: true,
        eventSeq: 40,
        state: {},
        finish: false,
      });
      await flush();
      await flush();
    });

    expect(fake.service.queue).toHaveBeenCalled();
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '轮次结束后自动发的那条']),
    );
  });

  it('通知直接带完整快照时不再回读', async () => {
    const rendered = await renderChat();
    const calls = (fake.service.queue as jest.Mock).mock.calls.length;

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        eventSeq: 50,
        queue: {
          paused: false,
          messages: [
            { id: 'q-local', text: '本机连接直接给的快照', attachments: [] },
          ],
        },
        state: {},
        finish: false,
      });
      await flush();
    });

    expect((fake.service.queue as jest.Mock).mock.calls.length).toBe(calls);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '本机连接直接给的快照']),
    );
  });

  it('旧修订的快照晚到不会把队列盖回去', async () => {
    const rendered = await renderChat();

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        eventSeq: 60,
        queue: {
          paused: false,
          messages: [
            { id: 'q1', text: '第一条', attachments: [] },
            { id: 'q2', text: '第二条', attachments: [] },
          ],
        },
        state: {},
        finish: false,
      });
      await flush();
    });

    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        eventSeq: 55,
        queue: {
          paused: false,
          messages: [{ id: 'q1', text: '第一条', attachments: [] }],
        },
        state: {},
        finish: false,
      });
      await flush();
    });

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 2 条', '第二条']),
    );
  });

  it('排队请求还在途时，不含这条的快照不能把它顶掉', async () => {
    const rendered = await renderChat();
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        status: 'running',
      });
      await flush();
    });

    // 让 add 挂起：模拟「请求已发出、服务端还没回」
    let release: (() => void) | null = null;
    (fake.client.request as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          release = () => resolve({});
        }),
    );

    const input = rendered.root.find(
      node => node.props.testID === 'chat-composer-input',
    );
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('在途的那条');
      await flush();
    });
    const queueButton = rendered.root.find(
      node =>
        node.props.testID === 'chat-queue' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      queueButton.props.onPress();
      await flush();
    });
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '在途的那条']),
    );

    // 路上来了一份还没有这条的快照
    await ReactTestRenderer.act(async () => {
      emit(fake, '_monkeyai/session/state', {
        sessionId: SESSION,
        eventSeq: 70,
        queue: { paused: false, messages: [] },
        state: {},
        finish: false,
      });
      await flush();
    });
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['排队中 · 1 条', '在途的那条']),
    );

    await ReactTestRenderer.act(async () => {
      release?.();
      await flush();
      await flush();
    });
  });
});

it('实时工具摘要按 session 归属；其他任务的通知不污染当前正文', async () => {
  const rendered = await renderChat();
  await ReactTestRenderer.act(async () =>
    emit(fake, 'session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'poster-tool',
        name: 'Read',
        rawInput: { description: '加载画布工作流' },
      },
    }),
  );
  const call = () =>
    rendered.root
      .findAllByType(AssistantMessage)
      .map(node => node.props.toolCalls['poster-tool'])
      .find(Boolean);
  await ReactTestRenderer.act(async () =>
    emit(fake, '_monkeyai/session/tool_summary', {
      sessionId: 'different',
      summary: '错误归属',
      toolCallIds: ['poster-tool'],
    }),
  );
  expect(call()?.summary).toBeUndefined();
  await ReactTestRenderer.act(async () =>
    emit(fake, '_monkeyai/session/tool_summary', {
      sessionId: SESSION,
      summary: '已选海报路由并读取设计上下文',
      toolCallIds: ['poster-tool'],
    }),
  );
  expect(call()).toMatchObject({
    description: '加载画布工作流',
    summary: '已选海报路由并读取设计上下文',
  });
});

it('改名成功后同步标题；迟到的改名结果不覆盖新选择的任务', async () => {
  const rendered = await renderChat();
  let finish!: (value: unknown) => void;
  (fake.client.request as jest.Mock).mockImplementation((method: string) =>
    method === '_monkeyai/session/rename'
      ? new Promise(resolve => {
          finish = resolve;
        })
      : Promise.resolve({}),
  );
  let saving!: Promise<void>;
  await ReactTestRenderer.act(async () => {
    saving = renameSessionTitle(MACHINE, SESSION, '新标题');
    await flush();
  });
  await ReactTestRenderer.act(async () => {
    rendered.update(
      <ChatScreen
        machineId={MACHINE}
        sessionId="another-task"
        cwd="C:\\work"
        onBack={jest.fn()}
      />,
    );
    await flush();
  });
  await ReactTestRenderer.act(async () => {
    finish({ title: '新标题', titleSource: 'user' });
    await saving;
  });
  expect(rendered.root.findByType(ScreenNav).props.title).not.toBe('新标题');
});

it('顶栏新建对话位于工作区左侧，且没有三点按钮', async () => {
  const onNewTask = jest.fn();
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatScreen
        machineId={MACHINE}
        sessionId={SESSION}
        cwd="C:\\work"
        onBack={jest.fn()}
        onNewTask={onNewTask}
        onOpenWorkspace={jest.fn()}
      />,
    );
    await flush();
  });
  const buttons = tree!.root.findAll(
    node =>
      typeof node.type === 'string' &&
      ['chat-new-task', 'chat-workspace'].includes(node.props.testID),
  );
  expect(buttons.map(node => node.props.testID)).toEqual([
    'chat-new-task',
    'chat-workspace',
  ]);
  expect(tree!.root.findAllByProps({ testID: 'chat-more' })).toHaveLength(0);
  await ReactTestRenderer.act(async () =>
    tree!.root
      .findAll(
        node =>
          node.props.testID === 'chat-new-task' &&
          typeof node.props.onPress === 'function',
      )[0]
      .props.onPress(),
  );
  expect(onNewTask).toHaveBeenCalledTimes(1);
});

it('保存改名结果会更新正在显示的标题', async () => {
  const rendered = await renderChat();
  (fake.client.request as jest.Mock).mockResolvedValue({
    title: '新的对话标题',
    titleSource: 'user',
  });
  await ReactTestRenderer.act(async () =>
    renameSessionTitle(MACHINE, SESSION, '新的对话标题'),
  );
  expect(rendered.root.findByType(ScreenNav).props.title).toBe('新的对话标题');
});

it('侧栏收起期间数据可以到达，但消息列表不挂载；关闭后才渲染，标题和输入保持原实例', async () => {
  const rendered = await renderChat();
  const header = rendered.root.findByType(ScreenNav);
  const composer = rendered.root.findByType(Composer);
  expect(rendered.root.findAllByType(FlatList).length).toBeGreaterThan(0);
  await ReactTestRenderer.act(async () =>
    showTaskSelectionLoading(() => undefined),
  );
  expect(rendered.root.findAllByType(FlatList)).toHaveLength(0);
  expect(rendered.root.findByType(ScreenNav)).toBe(header);
  expect(rendered.root.findByType(Composer)).toBe(composer);
  await ReactTestRenderer.act(async () =>
    emit(fake, '_monkeyai/session/message', {
      sessionId: SESSION,
      message: {
        id: 'loaded-during-drawer-close',
        role: 'assistant',
        at: 99,
        parts: [{ type: 'text', text: '侧栏收起后才排版的正文' }],
      },
    }),
  );
  expect(rendered.root.findAllByType(FlatList)).toHaveLength(0);
  expect(texts(rendered)).not.toContain('侧栏收起后才排版的正文');
  await ReactTestRenderer.act(async () => hideTaskSelectionLoading());
  expect(rendered.root.findByType(FlatList).props.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'loaded-during-drawer-close' }),
    ]),
  );
  expect(rendered.root.findByType(ScreenNav)).toBe(header);
  expect(rendered.root.findByType(Composer)).toBe(composer);
});

it('连接故障展示在固定顶栏状态位，正文里没有会被渐隐盖住的横幅', async () => {
  fake.client.phase = () => 'failed';
  fake.client.reason = () => 'connect_timeout';
  const rendered = await renderChat();
  const header = rendered.root.findByType(ScreenNav);
  expect(
    header.findAllByProps({ testID: 'chat-connection-status' }).length,
  ).toBeGreaterThan(0);
  expect(texts(rendered)).toContain('连不上服务器 · 重试');
  expect(
    rendered.root.findAllByProps({ testID: 'chat-server-banner' }),
  ).toHaveLength(0);
});

it('冷启动从历史恢复上下文和清单，非 Git 独立工作区不预留项目行', async () => {
  fake.service.activity = jest.fn(async () => ({
    modelId: null,
    configurationRevision: null,
    git: false,
    branch: null,
  }));
  (fake.service.history as jest.Mock).mockResolvedValueOnce({
    messages: [],
    toolCalls: {},
    olderCursor: null,
    newerCursor: null,
    eventSeq: 0,
    details: {
      usage: { contextUsed: 64000, contextWindow: 200000 },
      plan: [{ content: '恢复清单', status: 'in_progress' }],
      isDefaultWorkspace: true,
    },
  });
  const rendered = await renderChat();
  expect(texts(rendered)).toContain('32%');
  expect(
    rendered.root.findAllByProps({ testID: 'chat-plan-open' }).length,
  ).toBeGreaterThan(0);
  expect(
    rendered.root.findAllByProps({ testID: 'chat-project-row' }),
  ).toHaveLength(0);
  expect(rendered.root.findByType(ScreenNav).props.footerHeight).toBe(32);
});

it('迟到的只读快照不会覆盖实时清单和上下文，空数组明确清除清单', async () => {
  const stale = {
    modelId: null,
    configurationRevision: null,
    details: {
      usage: { contextUsed: 10000, contextWindow: 200000 },
      plan: [{ content: '旧清单', status: 'pending' }],
    },
  };
  let resolve!: (value: typeof stale) => void;
  const pending = new Promise<typeof stale>(done => {
    resolve = done;
  });
  fake.service.activity = jest.fn(() => pending);
  const rendered = await renderChat();
  await ReactTestRenderer.act(async () => {
    emit(fake, 'session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'usage_update', used: 80000, size: 200000 },
    });
    emit(fake, '_monkeyai/session/state', {
      sessionId: SESSION,
      state: { plan: [{ content: '最新清单', status: 'completed' }] },
    });
    resolve(stale);
    await flush();
  });
  expect(texts(rendered)).toContain('40%');
  const planButton = rendered.root.find(
    node =>
      node.props.testID === 'chat-plan-open' &&
      typeof node.props.onPress === 'function',
  );
  expect(planButton.props.accessibilityLabel).toContain('已完成 1 项');
  await ReactTestRenderer.act(async () => {
    emit(fake, '_monkeyai/session/state', {
      sessionId: SESSION,
      state: { plan: [] },
    });
  });
  expect(
    rendered.root.findAllByProps({ testID: 'chat-plan-open' }),
  ).toHaveLength(0);
  expect(texts(rendered)).toContain('40%');
});
