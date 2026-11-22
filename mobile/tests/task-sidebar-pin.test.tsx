/**
 * [INPUT]: 依赖组件 TaskSidebar、选择 store 与置顶状态钩子。
 * [OUTPUT]: 覆盖长按任务后的批量操作条：置顶按钮位于归档左侧、点击接线、
 *           所选任务全部已置顶时切换为「取消置顶」。
 * [POS]: 侧栏多选底栏的回归；按钮顺序与文案错了，用户会找不到置顶入口。
 */

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { SettingsScope } from '../src/ui/settings/controls';
import { TaskSidebar } from '../src/components/TaskSidebar';
import { enterSelection, resetSelectionForTests } from '../src/store/selection';
import type { AuthSession } from '../src/types';

const pinnedState = { all: false };

jest.mock('../src/store/sessions', () => ({
  useAllPinned: () => pinnedState.all,
}));
jest.mock('../src/components/DrawerTasks', () => ({ DrawerTasks: () => null }));
jest.mock('../src/components/DrawerControls', () => ({
  DrawerDeviceButton: () => null,
  DrawerAccountSwitcher: () => null,
}));
jest.mock('../src/update/service', () => ({
  useAppUpdate: () => ({ available: false }),
}));
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

const session: AuthSession = {
  serverUrl: 'https://example.test',
  userId: 'user',
  userName: '测试用户',
  accessToken: 'token',
  refreshToken: 'refresh',
  expiresAt: Date.now() + 60_000,
  grantId: 'grant',
  scopes: [],
};

let tree: Renderer.ReactTestRenderer | undefined;
let onPin: jest.Mock;

function mount(): Renderer.ReactTestRenderer {
  onPin = jest.fn();
  act(() => {
    tree = Renderer.create(
      <SettingsScope>
        <TaskSidebar
          visible
          session={session}
          machineId="mac"
          deviceLabel="Mac"
          deviceOnline
          onNavigate={jest.fn()}
          onOpenSession={jest.fn()}
          onCreate={jest.fn()}
          onSettings={jest.fn()}
          onDevice={jest.fn()}
          onPin={onPin}
          onArchive={jest.fn()}
          onDelete={jest.fn()}
        />
      </SettingsScope>,
    );
  });
  return tree!;
}

function buttonOrder(rendered: Renderer.ReactTestRenderer): string[] {
  const ids = ['selection-pin', 'selection-archive', 'selection-delete'];
  const seen: string[] = [];
  for (const node of rendered.root.findAll(item =>
    ids.includes(item.props.testID),
  )) {
    if (node.props.testID && !seen.includes(node.props.testID)) {
      seen.push(node.props.testID);
    }
  }
  return seen;
}

function pressPin(rendered: Renderer.ReactTestRenderer): void {
  const target = rendered.root
    .findAll(
      node =>
        node.props.testID === 'selection-pin' &&
        typeof node.props.onPress === 'function',
    )
    .slice(-1)[0];
  act(() => target.props.onPress({ nativeEvent: {} }));
}

function labels(rendered: Renderer.ReactTestRenderer): string[] {
  return rendered.root
    .findAll(node => typeof node.props.children === 'string')
    .map(node => String(node.props.children));
}

beforeEach(() => {
  resetSelectionForTests();
  enterSelection('task-1');
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  resetSelectionForTests();
});

describe('多选底栏置顶按钮', () => {
  it('排在归档与删除左侧，点击后触发批量置顶', () => {
    const root = mount();
    expect(buttonOrder(root)).toEqual([
      'selection-pin',
      'selection-archive',
      'selection-delete',
    ]);
    expect(labels(root)).toContain('置顶');
    pressPin(root);
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  it('所选任务全部已置顶时显示「取消置顶」', () => {
    pinnedState.all = true;
    const root = mount();
    expect(labels(root)).toContain('取消置顶');
  });
});

