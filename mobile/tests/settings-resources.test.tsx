/**
 * [INPUT]: 依赖资源设置页、隔离的账号策略与写入回执。
 * [OUTPUT]: 验证资源分组、默认开关、禁止创建和待审核规则回执。
 * [POS]: 移动资源设置分区的交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
jest.mock('../src/lib/endpoint-id', () => ({
  loadOrCreateMachineId: async () => 'test-client-id',
}));
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/auth/session', () => ({
  auth: { onChange: () => () => {}, current: () => ({ userId: 'me' }) },
}));
jest.mock('../src/api/settings', () => ({
  accountIdentity: () => 'account',
  requestSettings: jest.fn(),
  setResourceDefault: jest.fn(),
}));
jest.mock('../src/components/markdown/Render', () => ({
  Markdown: () => null,
}));
import type { SettingsResource } from '../src/api/settings';
import type { ResourcePage } from '../src/lib/settings-resources';
const mockConfig: {
  resourcePreferences: { enabled: Record<string, boolean> };
  server: Record<ResourcePage, SettingsResource[]>;
} = {
  resourcePreferences: { enabled: {} },
  server: {
    rules: [
      {
        id: 'required',
        name: '必选规则',
        required: true,
        ownership_type: 'system',
      },
      {
        id: 'mine',
        name: '个人规则',
        ownership_type: 'user',
        user: { id: 'me', name: '我' },
      },
    ],
    skills: [],
    experts: [],
    connectors: [],
  },
};
const mockWritePolicy = { canWrite: true, hint: '', refresh: jest.fn() };
jest.mock('../src/store/settings', () => ({
  useMemberResourceWritePolicy: () => mockWritePolicy,
  useSettingsConfig: () => ({
    value: mockConfig,
    loading: false,
    error: null,
    reload: jest.fn(),
    refresh: jest.fn(async () => {}),
  }),
  useSettingsQuery: () => ({
    value: null,
    loading: false,
    error: null,
    reload: jest.fn(),
  }),
}));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Clipboard, NativeModules, Text } from 'react-native';
import { Icon } from '../src/ui/Icon';
import { DevicePlatformIcon } from '../src/components/DevicePlatformIcon';
import { ResourceSettingsScreen } from '../src/screens/ResourceSettingsScreen';
import { SettingsDetailScreen } from '../src/screens/SettingsDetailScreen';
import { SettingsSection } from '../src/ui/settings/SettingsSection';
import { SettingsButton, SettingsInput } from '../src/ui/settings/controls';
import { requestSettings } from '../src/api/settings';
import { showToast } from '../src/ui/toast';
import { SettingsRow } from '../src/ui/settings/SettingsRow';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';

// 文案来自 i18n；这组断言写的是简中原文。
beforeAll(() => {
  installLocales();
});
beforeEach(() => {
  setLocale('zh-CN');
});

/** 资源列表首帧只画页头和指示器，下一帧才挂列表；这里把那帧推完再断言。 */
async function mountScreen(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return tree;
}

test.each<ResourcePage>(['experts', 'skills', 'rules', 'connectors'])(
  '%s aggregates each source into a single card',
  async page => {
    const previous = mockConfig.server[page];
    mockConfig.server[page] = [
      { id: 'sys-a', name: '系统 A', ownership_type: 'system' },
      {
        id: 'shared',
        name: '分享',
        description: '资源说明',
        ownership_type: 'user',
        user: { id: 'other', name: '小张' },
      },
      { id: 'sys-b', name: '系统 B', ownership_type: 'system' },
      {
        id: 'mine',
        name: '个人',
        ownership_type: 'user',
        user: { id: 'me', name: '我' },
      },
    ];
    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    try {
      tree = await mountScreen(
        <ResourceSettingsScreen
          page={page}
          machineId="machine"
          deviceName="电脑"
          onBack={() => {}}
          onSelect={() => {}}
        />,
      );
      const groups = tree.root
        .findAllByType(SettingsSection)
        .filter(n => n.props.testID?.startsWith('resources-group-'));
      expect(groups.map(n => n.props.label)).toEqual(['个人', '分享', '系统']);
      expect(groups.map(n => n.findAllByType(SettingsRow).length)).toEqual([
        1, 1, 2,
      ]);
      expect(groups[1].findByType(SettingsRow).props.subtitle).toBe(
        '资源说明 · 分享自 小张',
      );
      if (page === 'skills') {
        expect(groups[1].findByType(SettingsRow).props.subtitleLines).toBe(1);
      }
      expect(
        tree.root.findAll(n => n.props.testID === 'resources-refresh').length,
      ).toBeGreaterThan(0);
      expect(
        tree.root.findAllByType(Text).map(n => n.props.children),
      ).not.toContain('团队资源');
    } finally {
      mockConfig.server[page] = previous;
      const mounted = tree;
      if (mounted) await act(async () => mounted.unmount());
    }
  },
);

test('长技能列表保留描述但不会在首屏创建所有技能行', async () => {
  const previous = mockConfig.server.skills;
  mockConfig.server.skills = Array.from({ length: 200 }, (_, i) => ({
    id: String(i),
    name: '技能 ' + i,
    description: '完整描述 ' + i,
  }));
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    tree = await mountScreen(
      <ResourceSettingsScreen
        page="skills"
        machineId="machine"
        deviceName="电脑"
        onBack={() => {}}
        onSelect={() => {}}
      />,
    );
    const rows = tree.root.findAllByType(SettingsRow);
    expect(rows[0].props.subtitle).toBe('完整描述 0');
    expect(rows.length).toBeLessThan(200);
    expect(rows.some(row => row.props.testID === 'resource-row-199')).toBe(
      false,
    );
  } finally {
    mockConfig.server.skills = previous;
    await act(async () => tree?.unmount());
  }
});

test('mandatory rules have a required label and no default switch, optional rules can be changed', async () => {
  const tree = await mountScreen(
    <ResourceSettingsScreen
      page="rules"
      machineId="machine"
      deviceName="电脑"
      onBack={() => {}}
      onSelect={() => {}}
    />,
  );
  expect(tree.root.findAllByType(Text).map(n => n.props.children)).toContain(
    '必选',
  );
  expect(
    tree.root.findAll(n => n.props.testID === 'resource-default-required'),
  ).toHaveLength(0);
  expect(
    tree.root.findAll(n => n.props.testID === 'resource-default-mine').length,
  ).toBeGreaterThan(0);
  await act(async () => tree.unmount());
});

test('the scope note names the connected device and each optional switch sits inside its own row', async () => {
  const tree = await mountScreen(
    <ResourceSettingsScreen
      page="rules"
      machineId="machine"
      deviceName="电脑"
      onBack={() => {}}
      onSelect={() => {}}
    />,
  );
  const texts = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(texts).toContain(
    '每个规则右侧的开关用于控制这条规则在现在连接的设备 电脑 是否默认启用。仅对这台设备的新任务生效。',
  );
  // 旧实现把开关放在单独一行并带自己的「新任务默认启用」标题，现在只保留行内开关。
  expect(texts).not.toContain('新任务默认启用');
  const rows = tree.root.findAllByType(SettingsRow);
  const row = rows.find(n => n.props.testID === 'resource-row-mine')!;
  const ownSwitch = row.findAll(
    n => n.props.accessibilityLabel === '个人规则 新任务默认启用',
  );
  expect(ownSwitch.length).toBeGreaterThan(0);
  // 开关在展开箭头左侧：同一行的图标里箭头必须排在开关之后。
  const order = row.findAll(
    n =>
      n.props.accessibilityLabel === '个人规则 新任务默认启用' ||
      (n.type === Icon && n.props.name === 'chevron-right'),
  );
  expect(order[order.length - 1].type).toBe(Icon);
  // 必选规则的开关仍然不出现。
  expect(
    tree.root.findAll(n => n.props.testID === 'resource-default-required'),
  ).toHaveLength(0);
  await act(async () => tree.unmount());
});

test('the catalog mounts its rows only after the page itself is on screen', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <ResourceSettingsScreen
        page="rules"
        machineId="machine"
        deviceName="电脑"
        onBack={() => {}}
        onSelect={() => {}}
      />,
    );
  });
  // 首帧只画页头、说明和底部操作，列表留到下一帧：原生推入转场不被长列表阻塞。
  expect(tree.root.findAllByType(SettingsSection)).toHaveLength(0);
  expect(tree.root.findAllByType(SettingsRow)).toHaveLength(0);
  // 等待这一帧时给出 HeroUI Spinner，而不是一片空白。
  expect(
    tree.root.findAll(n => n.props.accessibilityLabel === '正在读取资源')
      .length,
  ).toBeGreaterThan(0);
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(tree.root.findAllByType(SettingsRow).length).toBeGreaterThan(0);
  await act(async () => tree.unmount());
});

test('notification page is an honest empty state without switches or permission status', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsDetailScreen
        page="notifications"
        machineId={null}
        onBack={() => {}}
        onOpen={() => {}}
      />,
    );
  });
  expect(tree.root.findAllByType(Text).map(n => n.props.children)).toContain(
    '目前暂不支持通知推送。',
  );
  expect(
    tree.root.findAll(n => n.props.accessibilityRole === 'switch'),
  ).toHaveLength(0);
  await act(async () => tree.unmount());
});

test('connection details show OS branding and actual device name, and copy Client ID without a chevron or footnote', async () => {
  const previous = NativeModules.MonkeyDeviceInfo;
  NativeModules.MonkeyDeviceInfo = {
    getConstants: () => ({ deviceName: 'iPhone 17 Pro', osVersion: '26.5' }),
  };
  const copied = jest
    .spyOn(Clipboard, 'setString')
    .mockImplementation(() => {});
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SettingsDetailScreen
          page="connection"
          machineId={null}
          onBack={() => {}}
          onOpen={() => {}}
        />,
      );
    });
    const rows = tree.root.findAllByType(SettingsRow);
    const client = rows.find(n => n.props.testID === 'connection-client')!;
    expect(client.props.label).toBe('iOS 26.5');
    expect(client.props.subtitle).toBe('iPhone 17 Pro');
    expect(client.findByType(DevicePlatformIcon).props.platform).toBe('ios');
    const id = rows.find(n => n.props.testID === 'connection-client-id')!;
    expect(id.props.subtitle).toBe('test-client-id');
    expect(
      id.findAllByType(Icon).some(n => n.props.name === 'chevron-right'),
    ).toBe(false);
    await act(async () => id.props.onPress());
    expect(copied).toHaveBeenCalledWith('test-client-id');
    expect(rows.some(n => n.props.label === 'Runtime 连接状态')).toBe(true);
    expect(
      rows.some(
        n => n.props.label === '反馈问题' || n.props.label === '联系支持',
      ),
    ).toBe(false);
    expect(
      tree.root.findAllByType(Text).some(n => n.props.children === '导出诊断'),
    ).toBe(false);
  } finally {
    await act(async () => tree?.unmount());
    NativeModules.MonkeyDeviceInfo = previous;
    copied.mockRestore();
  }
});

test('禁止创建规则时保留设备默认开关', async () => {
  mockWritePolicy.canWrite = false;
  const tree = await mountScreen(<ResourceSettingsScreen page="rules" machineId="machine" deviceName="电脑" onBack={() => {}} onSelect={() => {}} />);
  try {
    const create = tree.root.findAllByType(SettingsButton).find(button => button.findAllByType(Text).some(node => node.props.children === '创建个人规则'));
    expect(create?.props.disabled).toBe(true);
    expect(tree.root.findAll(node => node.props.testID === 'resource-default-mine')[0]?.props.disabled).toBe(false);
  } finally {
    mockWritePolicy.canWrite = true;
    await act(async () => tree.unmount());
  }
});

test('规则返回审核单时显示回执单号', async () => {
  jest.mocked(requestSettings).mockResolvedValueOnce({ kind: 'rule', resourceId: 'rule', approval_id: 'review-123' });
  const tree = await mountScreen(<ResourceSettingsScreen page="rules" resourceId="new" machineId="machine" deviceName="电脑" onBack={() => {}} onSelect={() => {}} />);
  try {
    const fields = tree.root.findAllByType(SettingsInput);
    await act(async () => { fields[0].props.onChangeText('个人规则'); fields[1].props.onChangeText('内容'); });
    const save = tree.root.findAllByType(SettingsButton).find(button => button.findAllByType(Text).some(node => node.props.children === '保存'));
    expect(save).toBeDefined();
    await act(async () => save!.props.onPress());
    expect(showToast).toHaveBeenCalledWith('已提交审核 (review-123)');
  } finally { await act(async () => tree.unmount()); }
});

test('规则保存前核对当前草稿，同一正式版本下的草稿变更会阻止覆盖', async () => {
  const snapshot = (name: string) => ({ etag: '"3"', resource: { id: 'mine', name: '正式名称', content: '正式正文', approval_id: 'ticket', draft: { name, content: '待审正文' } } });
  const request = jest.mocked(requestSettings);
  request.mockClear();
  request.mockResolvedValueOnce(snapshot('待审名称')).mockResolvedValueOnce(snapshot('另一端新名称'));
  const tree = await mountScreen(<ResourceSettingsScreen page="rules" resourceId="mine" machineId="draft-device" deviceName="电脑" onBack={() => {}} onSelect={() => {}} />);
  try {
    const fields = tree.root.findAllByType(SettingsInput);
    expect(fields.map(field => field.props.value)).toEqual(['待审名称', '待审正文']);
    await act(async () => fields[1]!.props.onChangeText('修改正文'));
    await act(async () => { await tree.root.findAllByType(SettingsButton).find(button => button.props.disabled === false)!.props.onPress(); });
    expect(request.mock.calls.map(call => call[1])).toEqual(['_monkeyai/resources/get', '_monkeyai/resources/get']);
    expect(fields[1]!.props.value).toBe('修改正文');
  } finally { await act(async () => tree.unmount()); }
});
