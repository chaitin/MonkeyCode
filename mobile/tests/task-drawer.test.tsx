/** 抽屉关闭后才导航，返回键先退出多选；不调用真实服务。 */
import React from 'react';
import { Animated, Modal, Platform } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { TaskDrawer, type TaskDrawerProps } from '../src/components/TaskDrawer';
import { TaskSidebar } from '../src/components/TaskSidebar';

const mockTaskMounts = jest.fn();
import {
  enterSelection,
  resetSelectionForTests,
  selectionSnapshotForTests,
} from '../src/store/selection';
import type { AuthSession } from '../src/types';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/store/ui', () => ({
  useUI: () => ({ motionReduced: true }),
}));
jest.mock('../src/components/DrawerTasks', () => {
  const MockReact = require('react');
  const { Text } = require('react-native');
  return {
    DrawerTasks: (props: {
      onOpenSession(id: string, cwd: string, title: string): void;
      activeSessionId?: string;
    }) => {
      MockReact.useEffect(() => {
        mockTaskMounts();
      }, []);
      return MockReact.createElement(
        Text,
        {
          testID: 'drawer-test-session',
          accessibilityState: { selected: props.activeSessionId === 's1' },
          onPress: () => props.onOpenSession('s1', '/repo', '现有任务'),
        },
        '抽屉任务列表',
      );
    },
  };
});
const session: AuthSession = {
  serverUrl: 'https://example.test',
  userId: 'u1',
  userName: '测试账号',
  accessToken: '',
  refreshToken: '',
  expiresAt: 0,
  grantId: '',
  scopes: [],
};
let tree: Renderer.ReactTestRenderer | undefined;
let props: TaskDrawerProps;
beforeEach(() => {
  resetSelectionForTests();
  mockTaskMounts.mockClear();
  props = {
    visible: true,
    session,
    machineId: 'm1',
    deviceLabel: '工作机',
    deviceOnline: true,
    onClose: jest.fn(),
    onOpenSession: jest.fn(),
    onCreate: jest.fn(),
    onSettings: jest.fn(),
    onDevice: jest.fn(),
    onArchive: jest.fn(),
    onDelete: jest.fn(),
  };
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: callback => {
      callback?.({ finished: true });
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  resetSelectionForTests();
});
async function mount(overrides: Partial<TaskDrawerProps> = {}) {
  await act(async () => {
    tree = Renderer.create(<TaskDrawer {...props} {...overrides} />);
  });
}
async function press(testID: string) {
  const target = tree!.root.findAll(
    node =>
      node.props.testID === testID && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => target.props.onPress());
}
it('从抽屉选择任务时，等待 iOS Modal 关闭，再携带任务上下文导航', async () => {
  await mount({ activeSessionId: 's1' });
  expect(
    tree!.root.findByProps({ testID: 'drawer-test-session' }).props
      .accessibilityState.selected,
  ).toBe(true);
  await press('drawer-test-session');
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onOpenSession).not.toHaveBeenCalled();
  await act(async () => tree!.root.findByType(Modal).props.onDismiss());
  expect(props.onOpenSession).toHaveBeenCalledWith('s1', '/repo', '现有任务');
  await act(async () => tree!.root.findByType(Modal).props.onDismiss());
  expect(props.onOpenSession).toHaveBeenCalledTimes(1);
});
it('Android 关闭后直接执行导航，不依赖 iOS 专有的 onDismiss', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await mount();
  await press('drawer-settings');
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onSettings).toHaveBeenCalledTimes(1);
});
it('系统返回先退出多选，第二次返回才关闭抽屉', async () => {
  enterSelection('s1');
  await mount();
  await act(async () => tree!.root.findByType(Modal).props.onRequestClose());
  expect(selectionSnapshotForTests().active).toBe(false);
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => tree!.root.findByType(Modal).props.onRequestClose());
  expect(props.onClose).toHaveBeenCalledTimes(1);
});
it('设备不可用时禁用新建；批量处理时系统返回不会打断操作', async () => {
  await mount({ createDisabled: true, busy: true });
  const create = tree!.root.findAll(
    node =>
      node.props.testID === 'drawer-new-task' &&
      node.props.disabled !== undefined,
  )[0];
  expect(create.props.disabled).toBe(true);
  await act(async () => tree!.root.findByType(Modal).props.onRequestClose());
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onCreate).not.toHaveBeenCalled();
});

it('设备入口等待抽屉关闭后复用现有设备 sheet，且不再显示返回箭头', async () => {
  await mount();
  expect(
    tree!.root.findAllByProps({ testID: 'tasks-drawer-close' }),
  ).toHaveLength(0);
  await press('drawer-device');
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onDevice).not.toHaveBeenCalled();
  await act(async () => tree!.root.findByType(Modal).props.onDismiss());
  expect(props.onDevice).toHaveBeenCalledTimes(1);
});

it('浮层侧栏开合保留任务列表挂载，换设备才建立新的订阅', async () => {
  const view = (visible: boolean, machineId = 'm1') => (
    <TaskSidebar
      {...props}
      visible={visible}
      machineId={machineId}
      onNavigate={jest.fn()}
    />
  );
  await act(async () => {
    tree = Renderer.create(view(false));
  });
  expect(mockTaskMounts).toHaveBeenCalledTimes(1);
  for (const visible of [true, false, true]) {
    await act(async () => tree!.update(view(visible)));
  }
  expect(mockTaskMounts).toHaveBeenCalledTimes(1);
  await act(async () => tree!.update(view(true, 'm2')));
  expect(mockTaskMounts).toHaveBeenCalledTimes(2);
});
it('浮层侧栏的主机名直接打开设备选择，不请求收起侧栏', async () => {
  const close = jest.fn();
  await act(async () => {
    tree = Renderer.create(<TaskSidebar {...props} onNavigate={close} />);
  });
  await press('drawer-device');
  expect(props.onDevice).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});
