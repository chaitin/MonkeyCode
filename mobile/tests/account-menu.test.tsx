/**
 * [INPUT]: 依赖 AccountMenu 与 auth 服务（测试里用 jest.mock 替身）。
 * [OUTPUT]: 覆盖菜单的账号渲染、切换、已退出账号的处置与「管理账号」入口。
 * [POS]: 头像账号菜单的回归；切换语义出错会让用户以为自己登错了账号。
 * [PROTOCOL]: 切换走 auth.switchTo；已退出的账号交给账号管理页，不在菜单里重登。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { AccountMenu } from '../src/components/AccountMenu';
import type { AccountSummary } from '../src/services';
import { theme } from '../src/ui/theme';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

// jest.mock 的工厂里不能引用外部变量，只有 mock 前缀的名字例外
const mockSwitchTo = jest.fn();
const mockListAccounts = jest.fn();
const mockProbeAccount = jest.fn();

jest.mock('../src/auth/session', () => ({
  auth: {
    listAccounts: (...args: unknown[]) => mockListAccounts(...args),
    probeAccount: (...args: unknown[]) => mockProbeAccount(...args),
    switchTo: (...args: unknown[]) => mockSwitchTo(...args),
  },
}));

function account(overrides: Partial<AccountSummary> = {}): AccountSummary {
  return {
    accountKey: 'k1',
    serverUrl: 'https://work.chaitin.net',
    userId: 'u1',
    userName: '吴权轩',
    userEmail: 'a@b.c',
    lastUsedAt: Date.now(),
    loggedIn: true,
    isCurrent: false,
    ...overrides,
  };
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    }
  };
  for (const node of tree.root.findAllByType('Text' as never)) {
    walk(node.props.children);
  }
  return out;
}

function byTestID(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID);
}

async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mount(
  props: Partial<React.ComponentProps<typeof AccountMenu>> = {},
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <AccountMenu
        visible
        onClose={jest.fn()}
        onSwitched={jest.fn()}
        onManageAccounts={jest.fn()}
        {...props}
      />,
    );
  });
  await flush();
  return tree!;
}

const CURRENT = account({ accountKey: 'cur', userName: '吴权轩', isCurrent: true });
const OTHER = account({ accountKey: 'other', userName: '张三' });

beforeEach(() => {
  jest.clearAllMocks();
  mockListAccounts.mockResolvedValue([CURRENT, OTHER]);
  mockProbeAccount.mockResolvedValue('ok');
  mockSwitchTo.mockResolvedValue({ userId: 'u2', userName: '张三' });
});

describe('AccountMenu', () => {
  it('列出当前账号与其他账号', async () => {
    const tree = await mount();
    const shown = texts(tree);
    expect(shown).toEqual(
      expect.arrayContaining(['切换账号', '吴权轩', '张三', '管理账号']),
    );
  });

  it('每条账号下方显示服务器 host', async () => {
    const tree = await mount();
    expect(texts(tree)).toEqual(expect.arrayContaining(['work.chaitin.net']));
  });

  it('点其他账号走 switchTo 并把新会话交给外层', async () => {
    const onSwitched = jest.fn();
    const onClose = jest.fn();
    const tree = await mount({ onSwitched, onClose });

    const row = byTestID(tree, 'account-menu-item-other').find(
      node => typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row?.props.onPress();
    });

    expect(mockSwitchTo).toHaveBeenCalledWith('other');
    expect(onSwitched).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u2' }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('切换失败时留在菜单里并提示，不误报成功', async () => {
    mockSwitchTo.mockRejectedValue(new Error('boom'));
    const onSwitched = jest.fn();
    const onClose = jest.fn();
    const tree = await mount({ onSwitched, onClose });

    const row = byTestID(tree, 'account-menu-item-other').find(
      node => typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row?.props.onPress();
    });

    expect(onSwitched).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(texts(tree)).toEqual(expect.arrayContaining(['切换失败，请重试']));
  });

  it('已退出的账号不在这里重登，直接进账号管理', async () => {
    mockListAccounts.mockResolvedValue([
      CURRENT,
      account({ accountKey: 'gone', userName: '李四', loggedIn: false }),
    ]);
    const onManageAccounts = jest.fn();
    const onClose = jest.fn();
    const tree = await mount({ onManageAccounts, onClose });

    expect(texts(tree)).toEqual(expect.arrayContaining(['已退出']));

    const row = byTestID(tree, 'account-menu-item-gone').find(
      node => typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      row?.props.onPress();
    });

    expect(mockSwitchTo).not.toHaveBeenCalled();
    expect(onManageAccounts).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('探测到失效的账号标出「登录已失效」', async () => {
    mockProbeAccount.mockResolvedValue('expired');
    const tree = await mount();
    await flush();
    expect(texts(tree)).toEqual(expect.arrayContaining(['登录已失效']));
  });

  it('探测 unreachable 时不标注，免得丢网被当成掉线', async () => {
    mockProbeAccount.mockResolvedValue('unreachable');
    const tree = await mount();
    await flush();
    expect(texts(tree)).not.toEqual(expect.arrayContaining(['登录已失效']));
  });

  it('点「管理账号」关闭菜单并跳转', async () => {
    const onManageAccounts = jest.fn();
    const onClose = jest.fn();
    const tree = await mount({ onManageAccounts, onClose });

    const item = byTestID(tree, 'account-menu-manage')[0];
    item.props.onPress();

    expect(onManageAccounts).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('点遮罩收起菜单', async () => {
    const onClose = jest.fn();
    const tree = await mount({ onClose });
    const backdrop = byTestID(tree, 'account-menu-backdrop')[0];
    backdrop.props.onPress();
    expect(onClose).toHaveBeenCalled();
  });

  it('当前账号不可点，避免点了没反应', async () => {
    const tree = await mount();
    // 当前账号单独渲染成一行，没有 onPress
    const current = byTestID(tree, 'account-menu-current')[0];
    expect(current).toBeTruthy();
    expect(byTestID(tree, 'account-menu-item-cur')).toHaveLength(0);
  });

  it('当前账号的头像文字翻成深色，白底白字会像没加载出来', async () => {
    const tree = await mount();
    const current = byTestID(tree, 'account-menu-current')[0];
    // 头像里的 Text 一定带上 avatarTextCurrent 那个样式
    const avatarLabel = current.findAllByType('Text' as never).find(node => {
      const children = node.props.children;
      return '吴权轩'.startsWith(String(children)) && String(children).length <= 2;
    });
    expect(avatarLabel).toBeTruthy();
    const style = StyleSheet.flatten(avatarLabel!.props.style) as { color?: string };
    expect(style.color).toBe(theme.color.text);
  });

  it('本机只有一个账号时也不显示空分组', async () => {
    mockListAccounts.mockResolvedValue([CURRENT]);
    const tree = await mount();
    expect(texts(tree)).not.toEqual(expect.arrayContaining(['本机还没有其他账号']));
  });
});
