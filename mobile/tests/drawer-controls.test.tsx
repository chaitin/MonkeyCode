import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import {
  DrawerAccountSwitcher,
  DrawerDeviceButton,
} from '../src/components/DrawerControls';
import { SettingsScope } from '../src/ui/settings/controls';
import { DevicePlatformIcon } from '../src/components/DevicePlatformIcon';
import { auth } from '../src/auth/session';
import type { AccountSummary } from '../src/services';
import type { AuthSession } from '../src/types';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/api/branding', () => ({
  readBranding: jest.fn(async () => ({
    workspaceName: '研发团队',
    productName: 'MonkeyAI',
  })),
}));
jest.mock('../src/auth/session', () => ({
  auth: {
    listAccounts: jest.fn(async () => [
      {
        accountKey: 'current',
        userName: '当前用户',
        serverUrl: 'https://example.test',
        isCurrent: true,
        loggedIn: true,
      },
    ]),
  },
}));

const renderOptions = {
  createNodeMock: () => ({
    measure: (callback: (...args: number[]) => void) =>
      callback(0, 0, 280, 44, 16, 60),
  }),
};
let tree: Renderer.ReactTestRenderer;
afterEach(() => act(() => tree?.unmount()));
async function press(id: string) {
  await act(async () => {
    // RN's host mock does not implement layout measurement; HeroUI anchors to it.
    for (const node of tree.root.findAll(() => true)) {
      const measure = node.instance?.measure;
      if (jest.isMockFunction(measure)) {
        measure.mockImplementation((callback: (...args: number[]) => void) =>
          callback(0, 0, 280, 44, 16, 60),
        );
      }
    }
    const target = tree.root
      .findAll(
        node =>
          node.props?.testID === id && typeof node.props.onPress === 'function',
      )
      .pop();
    if (!target) throw new Error(`Missing control ${id}`);
    target.props.onPress({ nativeEvent: {} });
  });
}
it('the transparent device entry delegates to the existing sheet opener', async () => {
  const open = jest.fn();
  await act(async () => {
    tree = Renderer.create(
      <SettingsScope>
        <DrawerDeviceButton label="工作电脑" platform="win32" onPress={open} />
      </SettingsScope>,
    );
  });
  expect(tree.root.findByType(DevicePlatformIcon).props.platform).toBe('win32');
  await press('drawer-device');
  expect(open).toHaveBeenCalledTimes(1);
  expect(
    tree.root.findAllByProps({ children: '工作电脑' }).length,
  ).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ children: '查看全部设备' })).toHaveLength(
    0,
  );
});
it('renders the account popup once when another page scope is also mounted', async () => {
  const session = {
    userName: '当前用户',
    serverUrl: 'https://example.test',
  } as AuthSession;
  await act(async () => {
    tree = Renderer.create(
      <>
        <SettingsScope />
        <SettingsScope>
          <DrawerAccountSwitcher session={session} onManage={jest.fn()} />
        </SettingsScope>
      </>,
      renderOptions,
    );
  });
  await press('drawer-account');
  // An overlay must mount into its own scope, not disappear or duplicate into other pages.
  const controls = tree.root.findAll(
    node =>
      node.props?.testID === 'drawer-account-manage' &&
      typeof node.type === 'string',
  );
  expect(controls).toHaveLength(1);
  expect(
    tree.root.findAllByProps({ children: '当前用户' }).length,
  ).toBeGreaterThan(1);
});

it('the account popup shows a team name and adds host only for matching team names', async () => {
  const account = (host: string, id: string): AccountSummary => ({
    accountKey: id,
    serverUrl: `https://${host}`,
    userId: id,
    userName: id,
    lastUsedAt: 1,
    isCurrent: false,
    loggedIn: true,
  });
  jest
    .mocked(auth.listAccounts)
    .mockResolvedValueOnce([
      account('alpha-team.test', 'a'),
      account('beta-team.test:8443', 'b'),
    ]);
  await act(async () => {
    tree = Renderer.create(
      <SettingsScope>
        <DrawerAccountSwitcher
          session={
            {
              userName: '当前用户',
              serverUrl: 'https://alpha-team.test',
            } as AuthSession
          }
          onManage={jest.fn()}
        />
      </SettingsScope>,
      renderOptions,
    );
  });
  await press('drawer-account');
  expect(
    tree.root.findAllByProps({ children: '研发团队 (alpha-team.test)' }).length,
  ).toBeGreaterThan(0);
  expect(
    tree.root.findAllByProps({ children: '研发团队 (beta-team.test:8443)' })
      .length,
  ).toBeGreaterThan(0);
});

it('closes the account popup when the sidebar is swiped away', async () => {
  const session = {
    userName: '当前用户',
    serverUrl: 'https://example.test',
  } as AuthSession;
  const view = (active: boolean) => (
    <SettingsScope>
      <DrawerAccountSwitcher
        active={active}
        session={session}
        onManage={jest.fn()}
      />
    </SettingsScope>
  );
  await act(async () => {
    tree = Renderer.create(view(true), renderOptions);
  });
  await press('drawer-account');
  expect(
    tree.root.findAllByProps({ testID: 'drawer-account-manage' }).length,
  ).toBeGreaterThan(0);
  await act(async () => tree.update(view(false)));
  expect(
    tree.root.findAllByProps({ testID: 'drawer-account-manage' }),
  ).toHaveLength(0);
});
