/** Team-name requests are public, shared and independent of account credentials and sidebar task refresh. */
import React from 'react';
import { Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import type { AccountSummary } from '../src/services';
import { readBranding } from '../src/api/branding';
import {
  rememberTeamName,
  useAccountGroups,
} from '../src/store/account-groups';
jest.mock('../src/oem', () => {
  const actual = jest.requireActual('../src/oem');
  return { ...actual, OEM: { id: 'test', names: { 'en-US': 'Test', 'zh-CN': '测试' }, acceptBrandOverride: true } };
});
jest.mock('../src/api/branding', () => ({ readBranding: jest.fn() }));
const read = jest.mocked(readBranding);
const trees = new Set<Renderer.ReactTestRenderer>();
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
function Probe({
  accounts,
  enabled,
  alwaysShowHost = false,
}: {
  accounts: AccountSummary[];
  enabled: boolean;
  alwaysShowHost?: boolean;
}) {
  const groups = useAccountGroups(accounts, enabled, { alwaysShowHost });
  return (
    <Text testID="labels">{groups.map(group => group.label).join('|')}</Text>
  );
}
async function mount(element: React.ReactElement) {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(element);
  });
  trees.add(tree);
  return tree;
}
function label(tree: Renderer.ReactTestRenderer) {
  return tree.root.findByProps({ testID: 'labels' }).props.children;
}
beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue({ workspaceName: '团队 A', productName: 'MonkeyAI' });
});
afterEach(async () => {
  await act(async () => trees.forEach(tree => tree.unmount()));
  trees.clear();
  jest.restoreAllMocks();
});
it('does not query a closed picker, then caches the name across reopening', async () => {
  const accounts = [account('cached-name.test')];
  const tree = await mount(<Probe accounts={accounts} enabled={false} />);
  expect(read).not.toHaveBeenCalled();
  expect(label(tree)).toBe('cached-name.test');
  await act(async () => tree.update(<Probe accounts={accounts} enabled />));
  expect(label(tree)).toBe('团队 A');
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () =>
    tree.update(<Probe accounts={accounts} enabled={false} />),
  );
  await act(async () => tree.update(<Probe accounts={accounts} enabled />));
  expect(read).toHaveBeenCalledTimes(1);
});
it('shares an in-flight request across pickers for the same server', async () => {
  const accounts = [account('shared-name.test')];
  let resolve!: (value: { workspaceName: string; productName: string }) => void;
  read.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  const tree = await mount(
    <>
      <Probe accounts={accounts} enabled />
      <Probe accounts={accounts} enabled />
    </>,
  );
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () =>
    resolve({ workspaceName: '共享团队', productName: 'MonkeyAI' }),
  );
  expect(
    tree.root
      .findAllByProps({ testID: 'labels' })
      .every(node => node.props.children === '共享团队'),
  ).toBe(true);
});
it('禁止覆盖时旧的团队标签不参与显示，也不预热远端品牌', async () => {
  const host = 'cached-brand.test';
  rememberTeamName('https://' + host, '不应显示的团队');
  const flag = jest.replaceProperty(require('../src/oem').OEM, 'acceptBrandOverride', false);
  try {
    const tree = await mount(<Probe accounts={[account(host)]} enabled />);
    expect(label(tree)).toBe(host);
    expect(read).not.toHaveBeenCalled();
  } finally {
    flag.restore();
  }
});
it('a failed refresh keeps the last known team name without blocking account choices', async () => {
  const server = 'https://offline-team.test';
  const now = Date.now();
  rememberTeamName(server, '已有团队');
  jest.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
  read.mockRejectedValue(new Error('offline'));
  const tree = await mount(
    <Probe accounts={[account('offline-team.test')]} enabled />,
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(label(tree)).toBe('已有团队');
});
it('an unknown team falls back to host when the server is unavailable', async () => {
  read.mockRejectedValue(new Error('unreachable'));
  const tree = await mount(
    <Probe accounts={[account('missing-team.test')]} enabled />,
  );
  expect(label(tree)).toBe('missing-team.test');
});
it('account lists display the fetched team name followed by host', async () => {
  read.mockResolvedValue({
    workspaceName: '长亭科技',
    productName: 'MonkeyAI',
  });
  const tree = await mount(
    <Probe accounts={[account('work-display.test')]} enabled alwaysShowHost />,
  );
  expect(label(tree)).toBe('长亭科技 (work-display.test)');
  expect(read).toHaveBeenCalledWith(
    'https://work-display.test',
    expect.any(Object),
  );
});
it('shared branding updates also update mounted account labels', async () => {
  const tree = await mount(
    <Probe
      accounts={[account('live-branding.test')]}
      enabled={false}
      alwaysShowHost
    />,
  );
  await act(async () =>
    rememberTeamName('https://live-branding.test', '新团队'),
  );
  expect(label(tree)).toBe('新团队 (live-branding.test)');
  expect(read).not.toHaveBeenCalled();
});
