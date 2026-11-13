let mockCommunityLink: string | null =
  'https://work.weixin.qq.com/gm/community';
jest.mock('../src/store/community-link', () => ({
  useCommunityLink: () => mockCommunityLink,
}));
/** Confirm the approved settings structure and navigation using real HeroUI components. */
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/auth/session', () => ({ auth: { current: () => null } }));
jest.mock('../src/store/models', () => ({
  useModelCatalog: () => ({
    models: [
      { ownership: 'user', mine: true },
      { ownership: 'user', mine: false },
      { ownership: 'system', mine: false },
    ],
    ready: true,
  }),
}));
jest.mock('../src/store/account-groups', () => ({
  useAccountGroups: () => [{ label: '测试团队' }],
}));
jest.mock('../src/api/settings', () => ({
  accountIdentity: () => 'account',
  fetchCreditAccount: async () => ({
    balance: '2580',
    quota: '10000',
    period_end_at: '2026-11-08T00:00:00+08:00',
  }),
  fetchTodayConsumption: async () => '128.00',
  formatCredit: (x: string) => Number(x).toFixed(2),
  formatLocalDeadline: () => '2026/11/08 00:00',
}));
jest.mock('../src/store/settings', () => ({
  ...jest.requireActual('../src/store/settings'),
  useSettingsConfig: () => ({
    value: {
      server: {
        experts: [{ id: 'expert', name: '系统专家', ownership_type: 'system' }],
        skills: [
          {
            id: 'skill',
            name: '分享技能',
            ownership_type: 'user',
            user: { id: 'other', name: '其他人' },
          },
        ],
        rules: [
          {
            id: 'rule',
            name: '我的规则',
            ownership_type: 'user',
            user: { id: 'u', name: '我' },
          },
        ],
        connectors: [],
      },
    },
    loading: false,
    error: null,
  }),
}));
const updateState = {
  enabled: true, checking: false, available: null as null | { version: string; publishedAt: string; changelog: { items: string[] } },
  upgradeNotes: [], artifact: null, downloading: false, progress: 0, downloadedId: null,
  permissionPending: false, error: null, notice: null, lastCheckedAt: 0,
};
jest.mock('../src/update/service', () => ({
  useAppUpdate: () => updateState,
  checkForUpdates: jest.fn(async () => null),
}));
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Linking, Text } from 'react-native';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { SettingsSection } from '../src/ui/settings/SettingsSection';
import { SettingsRow } from '../src/ui/settings/SettingsRow';
import type { AuthSession } from '../src/types';
import { saveRoleConfig, resetAssistantRoleForTests } from '../src/store/role';
import { resetSheetsForTests, sheetRequest } from '../src/store/sheets';
import { checkForUpdates } from '../src/update/service';

beforeEach(() => {
  resetAssistantRoleForTests();
  resetSheetsForTests();
  Object.assign(updateState, { available: null, checking: false });
  jest.mocked(checkForUpdates).mockClear();
});

test('settings groups, dedicated identity and resource pages follow the approved design', async () => {
  const open = jest.fn();
  const role = jest.fn();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen onOpenPage={open} onOpenRoleConfig={role} />,
    );
  });
  const labels = tree.root.findAllByType(Text).map(n => n.props.children);
  for (const x of [
    '偏好',
    'AI 资源',
    '诊断和反馈',
    '反馈问题',
    '产品官网',
    '加入交流群',
    'Runtime 未连接',
    '关于与更新',
    '对话展示',
    '对话形象',
    '语言',
    '连接状态',
  ])
    expect(labels).toContain(x);
  const about = tree.root
    .findAllByType(SettingsSection)
    .find(n => n.props.label === '关于与更新')!;
  expect(about.findAllByType(SettingsRow).map(n => n.props.label)).toEqual([
    '检查更新',
    '产品官网',
  ]);
  const diagnostics = tree.root
    .findAllByType(SettingsSection)
    .find(n => n.props.label === '诊断和反馈')!;
  expect(
    diagnostics.findAllByType(SettingsRow).map(n => n.props.label),
  ).toEqual(['本机缓存', '连接状态', '反馈问题', '加入交流群']);
  const version = about
    .findAllByType(SettingsRow)
    .find(n => n.props.label === '检查更新')!;
  await act(async () => version.props.onPress());
  // 更新不再有二级页：没有候选时直接手动检查，不触发页面跳转。
  expect(open).not.toHaveBeenCalled();
  expect(checkForUpdates).toHaveBeenCalledWith(true, true);
  expect(sheetRequest()).toBeNull();
  const feedback = tree.root
    .findAllByType(SettingsRow)
    .find(n => n.props.label === '反馈问题')!;
  await act(async () => feedback.props.onPress());
  expect(open).toHaveBeenCalledWith('feedback');
  expect(labels).not.toContain('退出登录');
  expect(labels).not.toContain('角色配置');
  expect(labels).not.toContain('任务通知');
  await act(async () => {
    tree.root
      .findAll(
        n =>
          n.props.testID === 'settings-role-config' &&
          typeof n.props.onPress === 'function',
      )[0]
      .props.onPress();
  });
  expect(role).toHaveBeenCalled();
  await act(async () => tree.unmount());
});

test('account overview uses account identity and remaining / quota, without a separate total', async () => {
  const session = {
    serverUrl: 'https://work.example.com',
    userId: 'u',
    userName: '林晓',
    userEmail: 'lin@example.com',
  } as AuthSession;
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<SettingsScreen session={session} />);
  });
  const strings = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(strings).toContain('林晓');
  expect(strings).toContain('lin@example.com');
  expect(strings).toContain('测试团队');
  expect(strings).toContain('2580.00 / 10000.00');
  expect(strings).toContain('128.00');
  expect(strings).not.toContain('总积分');
  expect(strings).not.toContain('当前账号');
  const accountCard = tree.root.findAll(
    n => n.props.testID === 'settings-account-card',
  )[0];
  const creditCard = tree.root.findAll(
    n => n.props.testID === 'settings-credit-card',
  )[0];
  expect(
    accountCard.findAllByType(Text).map(n => n.props.children),
  ).not.toContain('今日消耗');
  expect(
    creditCard.findAllByType(Text).map(n => n.props.children),
  ).not.toContain('林晓');
  for (const text of [
    '个人 1 / 分享 1 / 系统 1',
    '个人 0 / 分享 0 / 系统 1',
    '个人 0 / 分享 1 / 系统 0',
    '个人 1 / 分享 0 / 系统 0',
    '个人 0 / 分享 0 / 系统 0',
  ])
    expect(strings).toContain(text);
  for (const label of ['模型', '专家', '技能', '规则', '连接器']) {
    const row = tree.root
      .findAllByType(SettingsRow)
      .find(n => n.props.label === label)!;
    expect(row.props.value).toMatch(/^个人 \d+ \/ 分享 \d+ \/ 系统 \d+$/);
    expect(row.props.subtitle).toBeUndefined();
  }
  await act(async () =>
    saveRoleConfig({
      user: { nickname: '小林', avatarUri: 'file:///user.jpg' },
      assistant: { nickname: '助手小猴', avatarUri: 'file:///assistant.jpg' },
    }),
  );
  const updated = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(updated).toContain('小林 / 助手小猴');
  expect(
    tree.root.findAll(n => n.props.source?.uri === 'file:///user.jpg'),
  ).toHaveLength(0);
  await act(async () => tree.unmount());
});

test('website shows its domain, community opens only on press, and unavailable QR hides the entry', async () => {
  const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = ReactTestRenderer.create(<SettingsScreen />);
    });
    const rows = tree.root.findAllByType(SettingsRow);
    expect(rows.find(n => n.props.label === '产品官网')?.props.value).toBe(
      'work.baizhi.cloud',
    );
    expect(opened).not.toHaveBeenCalled();
    await act(async () =>
      rows.find(n => n.props.label === '加入交流群')!.props.onPress(),
    );
    expect(opened).toHaveBeenCalledWith(mockCommunityLink);
    mockCommunityLink = null;
    await act(async () => tree.update(<SettingsScreen />));
    expect(
      tree.root
        .findAllByType(SettingsRow)
        .some(n => n.props.label === '加入交流群'),
    ).toBe(false);
  } finally {
    await act(async () => tree?.unmount());
    mockCommunityLink = 'https://work.weixin.qq.com/gm/community';
    opened.mockRestore();
  }
});

test('检测到新版本时行尾显示红点与版本号，点击直接弹更新提示而不是二级页', async () => {
  Object.assign(updateState, {
    available: { version: '26.1112.1', publishedAt: '2026-11-12T08:00:00Z', changelog: { items: ['修复。'] } },
  });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<SettingsScreen />);
  });
  const row = tree.root
    .findAllByType(SettingsRow)
    .find(n => n.props.label === '检查更新')!;
  const badge = tree.root.find(
    node => node.props.testID === 'settings-update-badge' && typeof node.type === 'string',
  );
  expect(badge.findAllByType(Text).map(n => n.props.children).flat()).toContain('新版本 ');
  expect(badge.findAllByType(Text).map(n => n.props.children).flat()).toContain('26.1112.1');
  await act(async () => row.props.onPress());
  expect(sheetRequest()).toMatchObject({ kind: 'app-update' });
  expect(checkForUpdates).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});
