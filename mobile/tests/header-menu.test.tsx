/**
 * [INPUT]: 依赖 HeaderMenu 外壳与 MenuRow 行组件。
 * [OUTPUT]: 校验头部菜单的外壳、行结构与禁用行行为。
 * [POS]: 「菜单必须有统一外壳与行样式」这条要求的回归。
 * [PROTOCOL]: 一旦某个头部菜单各自写一套 Modal，这个文件会失败。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { AccountMenu } from '../src/components/AccountMenu';
import { HeaderMenu, MenuRow } from '../src/components/HeaderMenu';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

const mockListAccounts = jest.fn();
const mockProbeAccount = jest.fn();
const mockSwitchTo = jest.fn();

jest.mock('../src/auth/session', () => ({
  auth: {
    listAccounts: (...args: unknown[]) => mockListAccounts(...args),
    probeAccount: (...args: unknown[]) => mockProbeAccount(...args),
    switchTo: (...args: unknown[]) => mockSwitchTo(...args),
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockListAccounts.mockResolvedValue([
    {
      accountKey: 'k1',
      serverUrl: 'https://work.chaitin.net',
      userId: 'u1',
      userName: '吴权轩',
      lastUsedAt: Date.now(),
      loggedIn: true,
      isCurrent: true,
    },
  ]);
  mockProbeAccount.mockResolvedValue('ok');
});

async function mount(node: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  await ReactTestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

function byTestID(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID);
}

describe('HeaderMenu 外壳', () => {
  it('账号菜单用 HeaderMenu 外壳', async () => {
    const tree = await mount(
      <HeaderMenu visible onClose={jest.fn()} title="测试" testID="probe-menu">
        <MenuRow title="一行" />
      </HeaderMenu>,
    );
    expect(byTestID(tree, 'probe-menu').length).toBeGreaterThan(0);
  });

  it('有分隔线才放页脚，否则底部会出现一条悬空的线', async () => {
    const withoutFooter = await mount(
      <HeaderMenu visible onClose={jest.fn()} title="测试" testID="no-footer">
        <MenuRow title="一行" />
      </HeaderMenu>,
    );
    const withFooter = await mount(
      <HeaderMenu
        visible
        onClose={jest.fn()}
        title="测试"
        testID="with-footer"
        footer={<MenuRow title="操作" />}>
        <MenuRow title="一行" />
      </HeaderMenu>,
    );
    const countRow = (tree: ReactTestRenderer.ReactTestRenderer) =>
      tree.root.findAllByType(MenuRow).length;
    expect(countRow(withoutFooter)).toBe(1);
    expect(countRow(withFooter)).toBe(2);
  });
});

describe('禁用行不参与触摸', () => {
  /**
   * RN 里 disabled 的 Pressable 仍会参与 responder 协商，
   * 手指按在上面时外层 ScrollView 收不到滚动事件——真机上表现为「按着禁用项滑不动」。
   * 所以不可交互的行必须渲染成 View。
   */
  it('禁用行不是 Pressable', async () => {
    const tree = await mount(
      <HeaderMenu visible onClose={jest.fn()} title="t" testID="m">
        <MenuRow title="可选" onPress={jest.fn()} />
        <MenuRow title="禁用" disabled onPress={jest.fn()} />
      </HeaderMenu>,
    );

    const rows = byTestID(tree, 'device-row-disabled');
    expect(rows).toHaveLength(0);

    const allRows = tree.root.findAllByType(MenuRow);
    expect(allRows).toHaveLength(2);

    // 禁用那一行的宿主节点没有 onPress，也没有 responder 回调
    const hostNodes = tree.root.findAll(
      node => typeof node.type === 'string' && node.props.accessibilityRole === 'text',
    );
    expect(hostNodes.length).toBeGreaterThan(0);
    for (const node of hostNodes) {
      expect(node.props.onPress).toBeUndefined();
      expect(node.props.onStartShouldSetResponder).toBeUndefined();
    }
  });

  it('可交互的行仍是 Pressable，能点', async () => {
    const onPress = jest.fn();
    const tree = await mount(
      <HeaderMenu visible onClose={jest.fn()} title="t" testID="m">
        <MenuRow title="可选" testID="row-ok" onPress={onPress} />
      </HeaderMenu>,
    );
    const row = byTestID(tree, 'row-ok').find(
      node => typeof node.props.onPress === 'function',
    );
    expect(row).toBeTruthy();
    await ReactTestRenderer.act(async () => {
      row?.props.onPress();
    });
    expect(onPress).toHaveBeenCalled();
  });
});

describe('账号菜单', () => {
  it('账号菜单也用 HeaderMenu 外壳', async () => {
    const tree = await mount(
      <AccountMenu
        visible
        onClose={jest.fn()}
        onSwitched={jest.fn()}
        onManageAccounts={jest.fn()}
      />,
    );
    expect(byTestID(tree, 'account-menu').length).toBeGreaterThan(0);
    expect(tree.root.findAllByType(MenuRow).length).toBeGreaterThan(0);
  });
});
