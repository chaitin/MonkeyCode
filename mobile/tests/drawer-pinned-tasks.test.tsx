/**
 * [INPUT]: 依赖 src/lib/session-groups 的置顶拆分与组件 DrawerTasks。
 * [OUTPUT]: 覆盖置顶任务单列在最前、不重复进入项目与时间分组、空置顶不画标题。
 * [POS]: 手机侧栏置顶分组的回归；错拆一次就会出现两行同一条任务。
 */

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { SettingsScope } from '../src/ui/settings/controls';
import { DrawerTasks } from '../src/components/DrawerTasks';
import { pinnedSessions, unpinnedSessions } from '../src/lib/session-groups';
import { resetSelectionForTests } from '../src/store/selection';
import type { SessionSummary } from '../src/types';

const mockSessions: { list: SessionSummary[] } = { list: [] };

jest.mock('../src/store/sessions', () => ({
  useSessions: () => ({
    sessions: mockSessions.list,
    loading: false,
    offline: false,
    refresh: jest.fn(),
  }),
}));
jest.mock('../src/store/projects', () => ({
  useProjects: () => ({
    projects: [
      {
        id: 'repo',
        name: '应用项目',
        cwd: '/repo',
        directories: [{ path: '/repo', missing: false }],
        missing: false,
        createdAt: '',
      },
    ],
    loading: false,
    refresh: jest.fn(),
  }),
}));
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

function session(
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    sessionId: 'task',
    title: '任务',
    cwd: '/notes',
    status: 'idle',
    isDefaultWorkspace: false,
    updatedAt: '2026-11-04T00:00:00Z',
    ...overrides,
  };
}

let tree: Renderer.ReactTestRenderer;
function create() {
  return Renderer.create(
    <SettingsScope>
      <DrawerTasks machineId="mac" onOpenSession={jest.fn()} />
    </SettingsScope>,
  );
}

afterEach(() => {
  act(() => tree?.unmount());
  resetSelectionForTests();
});

describe('置顶任务拆分', () => {
  it('只挑未归档、非子会话的置顶任务，并按更新时间倒序', () => {
    const items = [
      session({ sessionId: 'old-pin', pinned: true, updatedAt: '2026-11-01T00:00:00Z' }),
      session({ sessionId: 'new-pin', pinned: true, updatedAt: '2026-11-03T00:00:00Z' }),
      session({ sessionId: 'normal' }),
      session({ sessionId: 'archived-pin', pinned: true, archivedAt: '2026-11-02T00:00:00Z' }),
      session({
        sessionId: 'child-pin',
        pinned: true,
        parent: { sessionId: 'normal', toolCallId: 'call-1' },
      }),
    ];
    expect(pinnedSessions(items).map(item => item.sessionId)).toEqual([
      'new-pin',
      'old-pin',
    ]);
    expect(unpinnedSessions(items).map(item => item.sessionId)).toEqual([
      'normal',
      'archived-pin',
      'child-pin',
    ]);
  });
});

describe('侧栏置顶分组', () => {
  it('置顶单列在项目之前，且不会重复进入项目与时间分组', () => {
    mockSessions.list = [
      session({
        sessionId: 'pinned-task',
        title: '置顶任务',
        pinned: true,
        updatedAt: '2026-10-01T00:00:00Z',
      }),
      session({
        sessionId: 'project-task',
        title: '项目任务',
        cwd: '/repo',
      }),
      session({
        sessionId: 'ordinary-task',
        title: '普通任务',
        cwd: '/notes',
      }),
    ];
    act(() => {
      tree = create();
    });

    expect(
      tree.root.findAllByProps({ testID: 'drawer-pinned-group' }).length,
    ).toBeGreaterThan(0);
    // 行容器每个任务只有一个；出现两次就说明同一条任务同时进了置顶和别的分组
    const pinnedRows = tree.root.findAll(
      node =>
        node.props.testID === 'drawer-task-target-pinned-task' &&
        typeof node.type === 'string',
    );
    expect(pinnedRows).toHaveLength(1);

    const headings = tree.root
      .findAll(node => typeof node.props.children === 'string')
      .map(node => String(node.props.children));
    expect(headings.indexOf('置顶')).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf('置顶')).toBeLessThan(headings.indexOf('项目'));
  });

  it('没有置顶任务时不画置顶标题', () => {
    mockSessions.list = [session({ sessionId: 'ordinary-task' })];
    act(() => {
      tree = create();
    });
    expect(
      tree.root.findAllByProps({ testID: 'drawer-pinned-group' }),
    ).toHaveLength(0);
    const headings = tree.root
      .findAll(node => typeof node.props.children === 'string')
      .map(node => String(node.props.children));
    expect(headings).not.toContain('置顶');
  });
});
