/**
 * [INPUT]: 依赖 store/account-groups 的落盘缓存、ReplyBanner 与 store/reply-alerts。
 * [OUTPUT]: 覆盖 T18（团队名启动预取 + 落盘）与 T22（完成通知的未读共享集合）。
 *           T19（新建页预填设备默认模型）的回归在 tests/new-task.test.tsx。
 * [POS]: 这两条都要读 store 的模块级状态，所以每个用例前 reset。
 * [PROTOCOL]: 未读口径只有一份（task-reads），其它地方读 reply-alerts 的广播结果。
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/oem', () => {
  const actual = jest.requireActual('../src/oem');
  return { ...actual, OEM: { id: 'test', names: { 'en-US': 'Test', 'zh-CN': '测试' }, acceptBrandOverride: true } };
});
jest.mock('../src/api/branding', () => ({ readBranding: jest.fn() }));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { readBranding } from '../src/api/branding';
import {
  loadTeamNames,
  prefetchTeamNames,
  rememberTeamName,
  resetAccountGroupsForTests,
  useAccountGroups,
} from '../src/store/account-groups';
import {
  resetTaskUnread,
  setTaskUnread,
  useTaskUnread,
} from '../src/store/reply-alerts';
import { SettingsScope } from '../src/ui/settings/controls';
import type { AccountSummary } from '../src/services';

const read = jest.mocked(readBranding);

beforeEach(async () => {
  await AsyncStorage.clear();
  await resetAccountGroupsForTests();
  resetTaskUnread();
  read.mockReset();
  read.mockResolvedValue({ workspaceName: '团队 A', productName: 'MonkeyAI' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function account(host: string): AccountSummary {
  return {
    accountKey: host,
    serverUrl: `https://${host}`,
    userId: 'u',
    userName: 'User',
    lastUsedAt: 1,
    loggedIn: true,
    isCurrent: true,
  };
}

function Probe({ accounts }: { accounts: AccountSummary[] }) {
  const groups = useAccountGroups(accounts, true);
  return <Text testID="labels">{groups.map(g => g.label).join('|')}</Text>;
}

async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++)
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
}

describe('T18 团队名启动预取并落盘', () => {
  it('预取结果写进磁盘，冷启动能直接读到', async () => {
    prefetchTeamNames(['https://cold-start.test']);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);

    const raw = await AsyncStorage.getItem('account-groups.v1');
    expect(raw).toContain('团队 A');
    expect(raw).toContain('cold-start.test');
  });

  it('读盘后打开账号列表直接显示团队名，不必等网络', async () => {
    rememberTeamName('https://warm.test', '磁盘里的团队');
    await flush();
    read.mockImplementation(() => new Promise(() => undefined)); // 永不返回

    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(<Probe accounts={[account('warm.test')]} />);
    });
    await act(async () => loadTeamNames());
    expect(tree.root.findByProps({ testID: 'labels' }).props.children).toBe(
      '磁盘里的团队',
    );
  });

  it('预取失败静默，不抛错也不影响后续打开列表', async () => {
    read.mockRejectedValue(new Error('offline'));
    prefetchTeamNames(['https://nobody.test']);
    await flush();
    expect(read).toHaveBeenCalled();
    // 失败时不写脏数据
    expect(await AsyncStorage.getItem('account-groups.v1')).toBeNull();
  });
});

describe('T22 未读共享集合', () => {
  it('按设备隔离：换设备不沿用上一台的未读', () => {
    function ProbeUnread({ machineId }: { machineId: string }) {
      const unread = useTaskUnread(machineId);
      return (
        <Text testID={`unread-${machineId}`}>{[...unread].join(',')}</Text>
      );
    }
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <ProbeUnread machineId="mac-a" />
        </SettingsScope>,
      );
    });
    act(() => setTaskUnread('mac-a', new Set(['s1', 's2'])));
    expect(
      tree.root.findByProps({ testID: 'unread-mac-a' }).props.children,
    ).toBe('s1,s2');

    act(() =>
      tree.update(
        <SettingsScope>
          <ProbeUnread machineId="mac-b" />
        </SettingsScope>,
      ),
    );
    expect(
      tree.root.findByProps({ testID: 'unread-mac-b' }).props.children,
    ).toBe('');
  });

  it('resetTaskUnread 之后集合清空（退出登录 / 换账号）', () => {
    function ProbeUnread() {
      const unread = useTaskUnread('mac');
      return <Text testID="count">{unread.size}</Text>;
    }
    let tree!: Renderer.ReactTestRenderer;
    act(() => {
      tree = Renderer.create(
        <SettingsScope>
          <ProbeUnread />
        </SettingsScope>,
      );
    });
    act(() => setTaskUnread('mac', new Set(['s1'])));
    expect(tree.root.findByProps({ testID: 'count' }).props.children).toBe(1);
    act(() => resetTaskUnread());
    expect(tree.root.findByProps({ testID: 'count' }).props.children).toBe(0);
  });
});
