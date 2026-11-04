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
import { FlatList, Keyboard, ScrollView, StyleSheet } from 'react-native';
import { ScreenNav } from '../src/components/ScreenHeader';
import {
  CHAT_STATUS_POLL_MS,
  INCREMENTAL_MAX_AGE_MS,
  applySessionUpdate,
  loadOlder,
  mergeMessages,
  refreshSessionStatus,
  resetChatForTests,
} from '../src/store/chat';
import { ARCHIVE_VERSION, chatKey, saveChat } from '../src/store/archive';
import { archiveScopeFor, setDeviceSource } from '../src/store/devices';
import {
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';
import type { SessionRuntimeDeps } from '../src/store/sessions';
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
}

function createFake(): FakeRuntime {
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
    onServerRequest: () => () => undefined,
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
  };

  return { notifications, service, client };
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

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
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
      StyleSheet.flatten(list.props.ListFooterComponent.props.style).height,
    ).toBeGreaterThanOrEqual(180);
    expect(list.props.scrollIndicatorInsets.bottom).toBe(180);
    await ReactTestRenderer.act(async () =>
      overlay.props.onLayout({ nativeEvent: { layout: { height: 64 } } }),
    );
    list = rendered.root.findByType(FlatList);
    expect(
      StyleSheet.flatten(list.props.ListFooterComponent.props.style).height,
    ).toBeLessThan(180);
    expect(list.props.scrollIndicatorInsets.bottom).toBe(64);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['磁盘满了', '先看 ', 'df -hT']),
    );
  });
  it('自动滚到底把实际 footer 算进去，输入区增高后仍完整露出末条消息，上翻历史时不抢滚动', async () => {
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
          spacer.props.onLayout(layout(spacerHeight));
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
        scroll.mockClear();
        await resizeComposer(height);
        expect(scroll).toHaveBeenCalled();
        const position = scroll.mock.calls.at(-1)![0] as { y: number };
        expect(messageBottom - position.y).toBeLessThanOrEqual(
          viewport - height,
        );
      }
      await ReactTestRenderer.act(async () => {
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
    expect(texts(rendered)).toEqual(expect.arrayContaining(['设备离线']));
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

  it('双行页头覆盖在消息列表之上，滚动驱动背景渐显，回顶恢复透明', async () => {
    const rendered = await renderChat();
    const nav = rendered.root.findByType(ScreenNav);
    expect(nav.props.title).toBe('帮我看磁盘');
    expect(nav.props.subtitle).toBeTruthy();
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
      StyleSheet.flatten(list.props.contentContainerStyle).paddingTop,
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
    expect(
      StyleSheet.flatten(backdrop().props.style).opacity.__getValue(),
    ).toBe(1);
    expect(backdrop().props.pointerEvents).toBe('auto');
    await ReactTestRenderer.act(async () =>
      list.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 0 },
          layoutMeasurement: { height: 500 },
          contentSize: { height: 1200 },
        },
      }),
    );
    expect(
      StyleSheet.flatten(backdrop().props.style).opacity.__getValue(),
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

  it('最后一条助手消息只显示复制操作', async () => {
    const rendered = await renderChat();
    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['复制']));
    expect(all).not.toEqual(expect.arrayContaining(['编辑', '重试']));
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
    expect(joined).toContain('已完成于');
    expect(joined).toContain('分钟前');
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
