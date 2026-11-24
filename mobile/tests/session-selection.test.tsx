/**
 * [INPUT]: 依赖 store/selection 与 store/sessions 的注入点、SessionWriter。
 * [OUTPUT]: 覆盖多选的进入/切换/全选范围/退出，归档与批量删除的协议参数与半成功汇报，
 *           以及任务页长按进入多选、行内选择圈接管状态图标。
 * [POS]: 原型 05L「任务列表多选」的回归。
 * [PROTOCOL]: 归档走 `_monkeyai/session/flags`（逐条），删除走 `_monkeyai/sessions/delete`
 *             （一次请求，服务端回成功与失败清单）；全选只作用于「今天」分组。
 */

import React from 'react';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import ReactTestRenderer from 'react-test-renderer';

import { SessionWriter } from '../src/session/writer';
import { ModelService } from '../src/session/models';
import type { AcpClient, SessionService } from '../src/services';
import type { SessionSummary } from '../src/types';
import {
  enterSelection,
  exitSelection,
  resetSelectionForTests,
  selectionSnapshotForTests,
  toggleSelectAll,
  toggleSelection,
  syncSelectionTargets,
} from '../src/store/selection';
import {
  archiveSessions,
  useSessions,
  deleteSessions,
  pinSessions,
  reportTaskRead,
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';
import { resetUIForTests } from '../src/store/ui';

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';

function today(hour: number): string {
  const date = new Date();
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: overrides.sessionId ?? 's1',
    title: '任务一',
    cwd: 'C:\\work',
    updatedAt: today(10),
    status: 'idle',
    isDefaultWorkspace: true,
    ...overrides,
  };
}

function fakeClient(request: jest.Mock): AcpClient {
  return {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready',
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' }),
    capabilities: () => ({}),
    request: request as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
}

function install(
  sessions: SessionSummary[],
  request: jest.Mock = jest.fn(async () => ({})),
): { service: SessionService; request: jest.Mock } {
  const service: SessionService = {
    list: jest.fn(async () => sessions),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
    })),
    newer: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      newerCursor: null,
    })),
    setMode: jest.fn(async () => 'default'),
  };
  setSessionRuntimeDeps({
    createClient: () => fakeClient(request),
    createService: () => service,
    createWriter: () => new SessionWriter({ client: fakeClient(request) }),
    createModels: () => new ModelService({ client: fakeClient(request) }),
  });
  return { service, request };
}

beforeEach(async () => {
  resetSessionsForTests();
  resetUIForTests();
  resetSelectionForTests();
});

afterEach(() => {
  if (loader) ReactTestRenderer.act(() => loader?.unmount());
  loader = undefined;
  resetSessionsForTests();
  resetSelectionForTests();
  setSessionRuntimeDeps(null);
});

let loader: ReactTestRenderer.ReactTestRenderer | undefined;
function SessionLoader() {
  useSessions(MACHINE);
  return null;
}
describe('多选状态', () => {
  it('长按进入多选并选中该行', () => {
    syncSelectionTargets(['a', 'b'], ['a', 'b']);
    enterSelection('a');
    expect(selectionSnapshotForTests()).toMatchObject({
      active: true,
      ids: ['a'],
      count: 1,
    });
  });

  it('多选态下点同一行取消选中，但不会退出多选', () => {
    syncSelectionTargets(['a', 'b'], ['a', 'b']);
    enterSelection('a');
    toggleSelection('a');
    expect(selectionSnapshotForTests()).toMatchObject({
      active: true,
      count: 0,
    });
  });

  it('全选只覆盖范围（今天），别的组里手动选的保持不动', () => {
    syncSelectionTargets(
      ['today-1', 'today-2', 'yesterday-1'],
      ['today-1', 'today-2'],
    );
    enterSelection('yesterday-1');
    toggleSelectAll();
    expect(selectionSnapshotForTests().ids).toEqual([
      'yesterday-1',
      'today-1',
      'today-2',
    ]);
    // 再点一次是「全不选」，yesterday-1 仍然保留
    toggleSelectAll();
    expect(selectionSnapshotForTests().ids).toEqual(['yesterday-1']);
  });

  it('列表刷新后剔除已经消失的 id', () => {
    syncSelectionTargets(['a', 'b'], ['a', 'b']);
    enterSelection('a');
    toggleSelection('b');
    syncSelectionTargets(['a'], ['a']);
    expect(selectionSnapshotForTests().ids).toEqual(['a']);
  });

  it('退出多选会清空选择', () => {
    syncSelectionTargets(['a'], ['a']);
    enterSelection('a');
    exitSelection();
    expect(selectionSnapshotForTests()).toMatchObject({
      active: false,
      count: 0,
    });
  });
});

describe('写操作', () => {
  it('归档逐条发 session/flags，并带上 archived: true', async () => {
    const request: jest.Mock = jest.fn(async () => ({}));
    install(
      [summary({ sessionId: 'a' }), summary({ sessionId: 'b' })],
      request,
    );
    // 先建运行时：store 的 active 只在有订阅者时才存在
    await ReactTestRenderer.act(async () => {
      loader = ReactTestRenderer.create(<SessionLoader />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const result = await archiveSessions(['a', 'b']);
    expect(result.done).toEqual(['a', 'b']);
    const methods = request.mock.calls.map(call => call[0]);
    expect(methods.filter(m => m === '_monkeyai/session/flags')).toHaveLength(
      2,
    );
    const params = request.mock.calls[0][1] as unknown as {
      sessionId: string;
      archived: boolean;
    };
    expect(params).toMatchObject({ sessionId: 'a', archived: true });
  });

  it('上报已读只发 session/flags 的 read:true，不改置顶或归档', async () => {
    const request: jest.Mock = jest.fn(async () => ({}));
    install([summary({ sessionId: 'a' })], request);
    await ReactTestRenderer.act(async () => {
      loader = ReactTestRenderer.create(<SessionLoader />);
      await Promise.resolve();
      await Promise.resolve();
    });

    await reportTaskRead(MACHINE, 'a');
    const flags = request.mock.calls.filter(
      call => call[0] === '_monkeyai/session/flags',
    );
    expect(flags).toHaveLength(1);
    expect(flags[0][1]).toMatchObject({ sessionId: 'a', read: true });
    // 克制写法：不顺手带 pinned/archived，避免把别人的置顶一起清掉
    expect(flags[0][1]).not.toHaveProperty('pinned');
    expect(flags[0][1]).not.toHaveProperty('archived');
  });

  it('置顶逐条发 session/flags 的 pinned:true，只带置顶字段', async () => {
    const request: jest.Mock = jest.fn(async () => ({}));
    install(
      [summary({ sessionId: 'a' }), summary({ sessionId: 'b', pinned: true })],
      request,
    );
    await ReactTestRenderer.act(async () => {
      loader = ReactTestRenderer.create(<SessionLoader />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const result = await pinSessions(['a', 'b']);
    expect(result.done).toEqual(['a', 'b']);
    const flags = request.mock.calls.filter(
      call => call[0] === '_monkeyai/session/flags',
    );
    expect(flags).toHaveLength(2);
    expect(flags[0][1]).toMatchObject({ sessionId: 'a', pinned: true });
    // 只带置顶字段：置顶不能顺手改归档状态
    expect(flags[0][1]).not.toHaveProperty('archived');
  });

  it('上报已读失败不抛错：它只影响提示，不能挡住读消息', async () => {
    const request: jest.Mock = jest.fn(async () => {
      throw new Error('device offline');
    });
    install([summary({ sessionId: 'a' })], request);
    await ReactTestRenderer.act(async () => {
      loader = ReactTestRenderer.create(<SessionLoader />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await expect(reportTaskRead(MACHINE, 'a')).resolves.toBeUndefined();
  });

  it('批量删除走一次 sessions/delete，并按服务端回执汇报半成功', async () => {
    const request: jest.Mock = jest.fn(async (method: string) =>
      method === '_monkeyai/sessions/delete'
        ? { deleted: ['a'], failed: [{ sessionId: 'b', reason: '会话运行中' }] }
        : {},
    );
    install(
      [summary({ sessionId: 'a' }), summary({ sessionId: 'b' })],
      request,
    );
    await ReactTestRenderer.act(async () => {
      loader = ReactTestRenderer.create(<SessionLoader />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const result = await deleteSessions(['a', 'b']);
    expect(result.done).toEqual(['a']);
    expect(result.failed).toEqual([{ sessionId: 'b', reason: '会话运行中' }]);
    const deletes = request.mock.calls.filter(
      call => call[0] === '_monkeyai/sessions/delete',
    );
    expect(deletes).toHaveLength(1);
    expect(
      (deletes[0][1] as unknown as { sessionIds: string[] }).sessionIds,
    ).toEqual(['a', 'b']);
  });
});
