/**
 * [INPUT]: 依赖 store/sessions 的运行时登记（acquire/release/ensureConnected）与假客户端。
 * [OUTPUT]: 覆盖连接复用、延迟断开、并发 connect 只发起一次、断线重连后自动重拉。
 * [POS]: 会话运行时的生命周期回归；错误地重复 connect 会造成每次翻页都掉线。
 * [PROTOCOL]: AcpClient.connect 会拆掉现有连接，因此只能在其 idle/failed 时调用。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import {
  RUNTIME_LINGER_MS,
  SESSION_PHASE_POLL_MS,
  acquireRuntime,
  ensureConnected,
  hasRuntime,
  releaseRuntime,
  resetSessionsForTests,
  setSessionRuntimeDeps,
  useSessions,
} from '../src/store/sessions';
import type { AcpClient, SessionService } from '../src/services';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';

interface Fake {
  client: AcpClient;
  service: SessionService;
  setPhase(phase: ReturnType<AcpClient['phase']>): void;
}

function createFake(initial: 'idle' | 'ready' | 'connecting' = 'ready'): Fake {
  let phase: ReturnType<AcpClient['phase']> = initial;
  const client: AcpClient = {
    connect: jest.fn(async () => {
      phase = 'ready';
    }),
    disconnect: jest.fn(async () => {
      phase = 'idle';
    }),
    phase: () => phase,
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase }),
    capabilities: () => ({}),
    request: jest.fn(async () => ({})) as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
  const service: SessionService = {
    list: jest.fn(async () => []),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({ messages: [], toolCalls: {}, olderCursor: null })),
    newer: jest.fn(async () => ({ messages: [], toolCalls: {}, newerCursor: null })),
    setMode: jest.fn(async () => 'default'),
  };
  return {
    client,
    service,
    setPhase: next => {
      phase = next;
    },
  };
}

let fake: Fake;

beforeEach(() => {
  jest.useFakeTimers();
  fake = createFake();
  setSessionRuntimeDeps({
    createClient: () => fake.client,
    createService: () => fake.service,
    createWriter: () => new SessionWriter({ client: fake.client }),
    createModels: () => new ModelService({ client: fake.client }),
  });
});

afterEach(() => {
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('运行时生命周期', () => {
  it('重复 acquire 复用同一条连接与同一个 service', () => {
    const first = acquireRuntime(MACHINE);
    const second = acquireRuntime(MACHINE);
    expect(second).toBe(first);
    expect(second.client).toBe(fake.client);
    expect(second.service).toBe(fake.service);
    releaseRuntime(MACHINE);
    releaseRuntime(MACHINE);
  });

  it('refs 归零后延迟断开，期间再次 acquire 仍在', () => {
    acquireRuntime(MACHINE);
    releaseRuntime(MACHINE);
    expect(hasRuntime(MACHINE)).toBe(true);
    expect(fake.client.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(RUNTIME_LINGER_MS - 1);
    expect(hasRuntime(MACHINE)).toBe(true);

    // 页面切换的间隙：此时取用应当复用
    acquireRuntime(MACHINE);
    jest.advanceTimersByTime(RUNTIME_LINGER_MS * 2);
    expect(fake.client.disconnect).not.toHaveBeenCalled();
    releaseRuntime(MACHINE);
  });

  it('延迟到期后真的断开并清出登记表', () => {
    acquireRuntime(MACHINE);
    releaseRuntime(MACHINE);
    jest.advanceTimersByTime(RUNTIME_LINGER_MS);
    expect(hasRuntime(MACHINE)).toBe(false);
    expect(fake.client.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('ensureConnected', () => {
  it('已 ready 时不再 connect', async () => {
    const runtime = acquireRuntime(MACHINE);
    await ensureConnected(runtime);
    expect(fake.client.connect).not.toHaveBeenCalled();
    releaseRuntime(MACHINE);
  });

  it('并发调用只发起一次 connect', async () => {
    fake.setPhase('idle');
    const runtime = acquireRuntime(MACHINE);
    await Promise.all([
      ensureConnected(runtime),
      ensureConnected(runtime),
      ensureConnected(runtime),
    ]);
    expect(fake.client.connect).toHaveBeenCalledTimes(1);
    releaseRuntime(MACHINE);
  });

  it('正在握手时等待而不重复 connect', async () => {
    fake.setPhase('connecting');
    const runtime = acquireRuntime(MACHINE);
    // 200ms 后握手完成（与 waitForSettled 的轮询间隔一致）
    setTimeout(() => fake.setPhase('ready'), 200);

    const waiting = ensureConnected(runtime);
    await jest.advanceTimersByTimeAsync(400);
    await waiting;

    expect(fake.client.connect).not.toHaveBeenCalled();
    releaseRuntime(MACHINE);
  });

  it('failed 状态会重新发起 connect', async () => {
    fake.setPhase('idle');
    const runtime = acquireRuntime(MACHINE);
    await ensureConnected(runtime);
    expect(fake.client.connect).toHaveBeenCalledTimes(1);
    releaseRuntime(MACHINE);
  });
});

describe('断线重连后重拉', () => {
  it('phase 从非 ready 变回 ready 时再拉一次列表', async () => {
    let snapshot: ReturnType<typeof useSessions> | null = null;
    function Probe(): null {
      snapshot = useSessions(MACHINE);
      return null;
    }

    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(React.createElement(Probe));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fake.service.list).toHaveBeenCalledTimes(1);
    expect(snapshot!.phase).toBe('ready');

    // 掉线：轮询把 phase 记为 reconnecting
    fake.setPhase('reconnecting');
    await ReactTestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(SESSION_PHASE_POLL_MS);
    });
    expect(snapshot!.phase).toBe('reconnecting');
    expect(snapshot!.offline).toBe(true);

    // 重连成功：自动重拉，不需要用户下拉
    fake.setPhase('ready');
    await ReactTestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(SESSION_PHASE_POLL_MS);
      await Promise.resolve();
    });
    expect(snapshot!.phase).toBe('ready');
    expect(fake.service.list).toHaveBeenCalledTimes(2);

    ReactTestRenderer.act(() => tree?.unmount());
  });
});
