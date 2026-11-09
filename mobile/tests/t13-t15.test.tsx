/**
 * [INPUT]: 依赖 App 的 backRoute / Route 与 NativeTitleContextMenu。
 * [OUTPUT]: 覆盖 T13（对话页返回落到新建页并带回任务参数）与
 *           T15（没有原生标题菜单模块时用 JS 浮动 toolbar，而不是系统对话框）。
 * [POS]: 导航与标题菜单的回归；不连设备。
 * [PROTOCOL]: 鸿蒙没有 MonkeyTitleContextMenu 原生模块，兜底必须是有两个动作的浮层。
 */

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Alert, Platform, Text, UIManager } from 'react-native';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

import { backRoute } from '../App';
import { NativeTitleContextMenu } from '../src/components/NativeTitleContextMenu';
import { SettingsScope } from '../src/ui/settings/controls';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('T13 对话页返回落到新建页并带「回到任务」胶囊', () => {
  it('返回带上刚才那个任务的会话参数', () => {
    expect(
      backRoute({
        name: 'chat',
        sessionId: 'task-9',
        cwd: '/repo',
        title: '整理周报',
      }),
    ).toEqual({
      name: 'newTask',
      resume: { sessionId: 'task-9', cwd: '/repo', title: '整理周报' },
    });
  });

  it('从项目页进入新建页时仍然回项目页，不会带出自对话页的胶囊', () => {
    expect(backRoute({ name: 'newTask', from: 'projects' })).toEqual({
      name: 'projects',
    });
  });
});

describe('T15 长按标题在没有原生菜单模块时用浮动 toolbar', () => {
  function renderMenu(onAction: (action: string) => void = jest.fn()) {
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <NativeTitleContextMenu
            menuKey="m1:s1"
            title="周报"
            onAction={onAction}
          >
            <Text>周报</Text>
          </NativeTitleContextMenu>
        </SettingsScope>,
      );
    });
    return { tree, onAction };
  }

  function longPressable(tree: Renderer.ReactTestRenderer) {
    return tree.root.findAll(
      node =>
        node.props.testID === 'chat-title-menu' &&
        typeof node.props.onLongPress === 'function',
    )[0];
  }

  it('鸿蒙上不弹系统对话框，而是打开带「复制 / 修改标题」的浮层', async () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    const alert = jest.spyOn(Alert, 'alert');
    const { tree } = renderMenu();

    const title = longPressable(tree);
    expect(title).toBeTruthy();
    await act(async () => title.props.onLongPress());

    expect(
      tree.root.findAll(node => node.props.testID === 'chat-title-toolbar')
        .length,
    ).toBeGreaterThan(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it('浮层里的两个动作分别触发 copy / rename，并在选完后关闭', async () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    const { tree, onAction } = renderMenu();
    const title = longPressable(tree);
    await act(async () => title.props.onLongPress());

    const copy = tree.root.findAll(
      node =>
        node.props.testID === 'chat-title-toolbar-copy' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => copy.props.onPress());
    expect(onAction).toHaveBeenCalledWith('copy');
    expect(
      tree.root.findAll(node => node.props.testID === 'chat-title-toolbar'),
    ).toHaveLength(0);

    await act(async () => title.props.onLongPress());
    const rename = tree.root.findAll(
      node =>
        node.props.testID === 'chat-title-toolbar-rename' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => rename.props.onPress());
    expect(onAction).toHaveBeenLastCalledWith('rename');
  });

  it('原生模块不可用时的安卓同样落到浮层，不再弹系统对话框', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    // 测试环境里 UIManager 没有 MonkeyTitleContextMenu，走的正是兜底分支
    jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(false);
    const alert = jest.spyOn(Alert, 'alert');
    const { tree } = renderMenu();
    const title = longPressable(tree);
    await act(async () => title.props.onLongPress());
    expect(
      tree.root.findAll(node => node.props.testID === 'chat-title-toolbar')
        .length,
    ).toBeGreaterThan(0);
    expect(alert).not.toHaveBeenCalled();
  });
});
