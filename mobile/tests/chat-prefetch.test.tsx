/** Startup prefetch is read-only, bounded, account-scoped and cannot replace newer local data. */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { WebSocketAcpClient } from '../src/acp/client';
import { AcpSessionService } from '../src/session/service';
import {
  ChatHistoryPrefetcher,
  PREFETCH_CONCURRENCY,
  useChatHistoryPrefetch,
  type PrefetchReader,
} from '../src/store/chat-prefetch';
import { archiveScopeFor, setDeviceSource } from '../src/store/devices';
import { loadChat, loadSessions, saveChat } from '../src/store/archive';
import type { ChatMessage, SessionSummary } from '../src/types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/acp/client', () => ({ WebSocketAcpClient: jest.fn() }));
jest.mock('../src/session/service', () => ({
  AcpSessionService: jest.fn(),
  DEFAULT_HISTORY_LIMIT: 30,
}));

const session = (id: string): SessionSummary => ({
  sessionId: id,
  title: id,
  cwd: '/work',
  status: 'idle',
  updatedAt: '2026-11-06T06:00:00Z',
  isDefaultWorkspace: false,
});
const messages = (id: string): ChatMessage[] =>
  Array.from({ length: 30 }, (_, i) => ({
    id: `${id}-${i}`,
    role: i % 2 ? 'assistant' : 'user',
    at: i,
    parts: [{ type: 'text', text: `${id} ${i}` }],
  }));
const page = (id: string) => ({
  messages: messages(id),
  toolCalls: {},
  olderCursor: `${id}-older`,
  newerCursor: `${id}-newer`,
  eventSeq: 0,
});
const reader = (ids = ['s1']): PrefetchReader => ({
  connect: jest.fn(async () => undefined),
  close: jest.fn(async () => undefined),
  service: {
    list: jest.fn(async () => ids.map(session)),
    history: jest.fn(async (id: string) => page(id)),
  },
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));
let view: ReactTestRenderer.ReactTestRenderer | undefined;
const workers: ChatHistoryPrefetcher[] = [];
function worker(
  createReader: (id: string) => PrefetchReader,
  scopeFor = (id: string) => `account#${id}`,
) {
  const result = new ChatHistoryPrefetcher({ scopeFor, createReader });
  workers.push(result);
  return result;
}
beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});
afterEach(async () => {
  if (view) ReactTestRenderer.act(() => view?.unmount());
  view = undefined;
  workers.splice(0).forEach(item => item.dispose());
  setDeviceSource(null);
  await flush();
});

it('预取所有会话的最近 30 条与双向游标，包括第 16 个以后的会话，不改变已读状态', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => `session-${i}`);
  const source = reader(ids);
  const prefetch = worker(() => source);
  prefetch.enqueue(['device', 'device']);
  await prefetch.idle();
  expect(source.connect).toHaveBeenCalledTimes(1);
  expect(source.service.history).toHaveBeenCalledTimes(20);
  for (const id of ids) {
    expect(source.service.history).toHaveBeenCalledWith(id, 30, 'body');
    expect(await loadChat('account#device', id)).toEqual(
      expect.objectContaining({
        messages: messages(id),
        olderCursor: `${id}-older`,
        newerCursor: `${id}-newer`,
      }),
    );
  }
  expect(
    (await loadSessions('account#device'))?.map(item => item.sessionId),
  ).toEqual(ids);
  expect(source.close).toHaveBeenCalledTimes(1);
  expect(
    (await AsyncStorage.getAllKeys()).some(key =>
      key.startsWith('task.reads.'),
    ),
  ).toBe(false);
  prefetch.enqueue(['device']);
  await prefetch.idle();
  expect(source.service.history).toHaveBeenCalledTimes(20);
});

it('设备并发最多两台，完成后继续后续设备并释放连接', async () => {
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const opened: string[] = [];
  let active = 0,
    peak = 0;
  const prefetch = worker(id => {
    const result = reader();
    const gate = deferred<void>();
    gates.set(id, gate);
    result.connect = jest.fn(async () => {
      opened.push(id);
      active += 1;
      peak = Math.max(peak, active);
      await gate.promise;
    });
    result.close = jest.fn(async () => {
      active -= 1;
    });
    return result;
  });
  prefetch.enqueue(['a', 'b', 'c']);
  expect(opened).toEqual(['a', 'b']);
  gates.get('a')!.resolve();
  await flush();
  expect(opened).toEqual(['a', 'b', 'c']);
  gates.get('b')!.resolve();
  gates.get('c')!.resolve();
  await prefetch.idle();
  expect(peak).toBe(PREFETCH_CONCURRENCY);
  expect(active).toBe(0);
});

it('单条读取失败不阻断其他会话，下次目录刷新只补失败项', async () => {
  const source = reader(['failed', 'ok']);
  (source.service.history as jest.Mock).mockRejectedValueOnce(
    new Error('temporarily unavailable'),
  );
  const prefetch = worker(() => source);
  prefetch.enqueue(['a']);
  await prefetch.idle();
  expect(await loadChat('account#a', 'failed')).toBeNull();
  expect(await loadChat('account#a', 'ok')).not.toBeNull();
  prefetch.enqueue(['a']);
  await prefetch.idle();
  expect(await loadChat('account#a', 'failed')).not.toBeNull();
  expect(
    (source.service.history as jest.Mock).mock.calls.map(call => call[0]),
  ).toEqual(['failed', 'ok', 'failed']);
});

it('后台响应晚于前台消息更新时保留前台缓存', async () => {
  const pending = deferred<ReturnType<typeof page>>();
  const source = reader();
  (source.service.history as jest.Mock).mockReturnValueOnce(pending.promise);
  const prefetch = worker(() => source);
  prefetch.enqueue(['a']);
  await flush();
  await saveChat(
    'account#a',
    's1',
    messages('live'),
    {},
    { olderCursor: 'live-older', newerCursor: 'live-newer' },
  );
  pending.resolve(page('stale'));
  await prefetch.idle();
  expect((await loadChat('account#a', 's1'))?.messages).toEqual(
    messages('live'),
  );
});

it.each(['dispose', 'account-change'])(
  '账号退出／变更（%s）后丢弃旧响应且不启动后续会话',
  async reason => {
    let account = 'old';
    const pending = deferred<ReturnType<typeof page>>();
    const source = reader(['s1', 's2']);
    (source.service.history as jest.Mock).mockReturnValueOnce(pending.promise);
    const prefetch = worker(
      () => source,
      id => `${account}#${id}`,
    );
    prefetch.enqueue(['a']);
    await flush();
    if (reason === 'dispose') prefetch.dispose();
    else account = 'new';
    pending.resolve(page('old'));
    await prefetch.idle();
    expect(await loadChat('old#a', 's1')).toBeNull();
    expect(await loadChat('new#a', 's1')).toBeNull();
    expect(source.service.history).toHaveBeenCalledTimes(1);
    expect(source.close).toHaveBeenCalledTimes(1);
  },
);

it('启动恢复登录／重新登录会预加载，同一次生命周期重渲染不重复读取', async () => {
  const source = reader();
  (WebSocketAcpClient as jest.Mock).mockImplementation(() => ({
    connect: source.connect,
    disconnect: source.close,
  }));
  (AcpSessionService as jest.Mock).mockImplementation(() => source.service);
  const devices = ['a'];
  function Harness({ account }: { account: string | null }) {
    useChatHistoryPrefetch(account, devices);
    return null;
  }
  await ReactTestRenderer.act(async () => {
    view = ReactTestRenderer.create(<Harness account={null} />);
    await flush();
  });
  expect(source.connect).not.toHaveBeenCalled();
  setDeviceSource({
    serverUrl: 'https://example.test',
    userId: 'user-a',
    getToken: () => 'token',
  });
  await ReactTestRenderer.act(async () => {
    view!.update(<Harness account="user-a" />);
    await flush();
  });
  expect(source.service.history).toHaveBeenCalledTimes(1);
  expect(await loadChat(archiveScopeFor('a'), 's1')).not.toBeNull();
  await ReactTestRenderer.act(async () => {
    view!.update(<Harness account="user-a" />);
    await flush();
  });
  expect(source.service.history).toHaveBeenCalledTimes(1);
  await ReactTestRenderer.act(async () => {
    view!.update(<Harness account={null} />);
    await flush();
  });
  await ReactTestRenderer.act(async () => {
    view!.update(<Harness account="user-a" />);
    await flush();
  });
  expect(source.service.history).toHaveBeenCalledTimes(2);
  await ReactTestRenderer.act(async () => {
    view!.unmount();
    await flush();
  });
  await ReactTestRenderer.act(async () => {
    view = ReactTestRenderer.create(<Harness account="user-a" />);
    await flush();
  });
  expect(source.service.history).toHaveBeenCalledTimes(3);
});
