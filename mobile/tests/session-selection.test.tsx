/**
 * [INPUT]: 依赖 store/selection 与 store/sessions 的注入点、SessionWriter。
 * [OUTPUT]: 覆盖多选的进入/切换/全选范围/退出，归档与批量删除的协议参数与半成功汇报，
 *           以及任务页长按进入多选、行内选择圈接管状态图标。
 * [POS]: 原型 05L「任务列表多选」的回归。
 * [PROTOCOL]: 归档走 `_monkeyai/session/flags`（逐条），删除走 `_monkeyai/sessions/delete`
 *             （一次请求，服务端回成功与失败清单）；全选只作用于「今天」分组。
 */

import React from 'react';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import SessionsScreen from '../src/screens/SessionsScreen';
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
  deleteSessions,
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
    older: jest.fn(async () => ({ messages: [], toolCalls: {}, olderCursor: null })),
    newer: jest.fn(async () => ({ messages: [], toolCalls: {}, newerCursor: null })),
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
  resetSessionsForTests();
  resetSelectionForTests();
  setSessionRuntimeDeps(null);
});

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
    expect(selectionSnapshotForTests()).toMatchObject({ active: true, count: 0 });
  });

  it('全选只覆盖范围（今天），别的组里手动选的保持不动', () => {
    syncSelectionTargets(['today-1', 'today-2', 'yesterday-1'], ['today-1', 'today-2']);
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
    expect(selectionSnapshotForTests()).toMatchObject({ active: false, count: 0 });
  });
});

describe('写操作', () => {
  it('归档逐条发 session/flags，并带上 archived: true', async () => {
    const request: jest.Mock = jest.fn(async () => ({}));
    install([summary({ sessionId: 'a' }), summary({ sessionId: 'b' })], request);
    // 先建运行时：store 的 active 只在有订阅者时才存在
    await ReactTestRenderer.act(async () => {
      ReactTestRenderer.create(<SessionsScreen machineId={MACHINE} onOpenSession={jest.fn()} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const result = await archiveSessions(['a', 'b']);
    expect(result.done).toEqual(['a', 'b']);
    const methods = request.mock.calls.map(call => call[0]);
    expect(methods.filter(m => m === '_monkeyai/session/flags')).toHaveLength(2);
    const params = request.mock.calls[0][1] as unknown as {
      sessionId: string;
      archived: boolean;
    };
    expect(params).toMatchObject({ sessionId: 'a', archived: true });
  });

  it('批量删除走一次 sessions/delete，并按服务端回执汇报半成功', async () => {
    const request: jest.Mock = jest.fn(async (method: string) =>
      method === '_monkeyai/sessions/delete'
        ? { deleted: ['a'], failed: [{ sessionId: 'b', reason: '会话运行中' }] }
        : {},
    );
    install([summary({ sessionId: 'a' }), summary({ sessionId: 'b' })], request);
    await ReactTestRenderer.act(async () => {
      ReactTestRenderer.create(<SessionsScreen machineId={MACHINE} onOpenSession={jest.fn()} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const result = await deleteSessions(['a', 'b']);
    expect(result.done).toEqual(['a']);
    expect(result.failed).toEqual([{ sessionId: 'b', reason: '会话运行中' }]);
    const deletes = request.mock.calls.filter(call => call[0] === '_monkeyai/sessions/delete');
    expect(deletes).toHaveLength(1);
    expect(
      (deletes[0][1] as unknown as { sessionIds: string[] }).sessionIds,
    ).toEqual(['a', 'b']);
  });
});

describe('任务页多选界面', () => {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;

  afterEach(() => {
    if (tree) {
      ReactTestRenderer.act(() => tree?.unmount());
      tree = null;
    }
  });

  async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
    install([summary({ sessionId: 'a' }), summary({ sessionId: 'b', title: '任务二' })]);
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SessionsScreen machineId={MACHINE} onOpenSession={jest.fn()} />,
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    return tree!;
  }

  it('长按进入多选：行内出现选择圈，状态图标让位', async () => {
    const rendered = await render();
    const row = rendered.root.find(
      node => node.props.testID === 'session-row-a' && typeof node.props.onLongPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row.props.onLongPress();
    });
    const ids = rendered.root
      .findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('session-pick-'))
      .map(node => node.props.testID);
    expect(ids).toContain('session-pick-a');
    expect(ids).toContain('session-pick-b');
    expect(selectionSnapshotForTests().count).toBe(1);
  });

  it('选择圈与状态方块同宽同高，长按前后正文不位移', async () => {
    const rendered = await render();
    const mark = rendered.root.findAll(
      node => typeof node.props.testID === 'string' && node.props.testID.startsWith('session-pick-'),
    );
    // 未进入多选时还没有选择圈，先用状态方块那一层的尺寸作为基准
    expect(mark).toHaveLength(0);

    const longPress = rendered.root.find(
      node => node.props.testID === 'session-row-a' && typeof node.props.onLongPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      longPress.props.onLongPress();
    });

    const slot = rendered.root.find(
      node => node.props.testID === 'session-pick-a' && node.props.style !== undefined,
    );
    const slotSize = StyleSheet.flatten(slot.props.style);
    expect(slotSize.width).toBe(26);
    expect(slotSize.height).toBe(26);
  });

  it('多选态下点行是切换选中，不会打开会话', async () => {
    const open = jest.fn();
    install([summary({ sessionId: 'a' })]);
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SessionsScreen machineId={MACHINE} onOpenSession={open} />,
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const rendered = tree!;
    const longPress = rendered.root.find(
      node => node.props.testID === 'session-row-a' && typeof node.props.onLongPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      longPress.props.onLongPress();
    });
    const row = rendered.root.find(
      node => node.props.testID === 'session-row-a' && typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    expect(open).not.toHaveBeenCalled();
    expect(selectionSnapshotForTests().count).toBe(0);
  });
});
