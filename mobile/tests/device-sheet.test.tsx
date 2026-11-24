/**
 * [INPUT]: 依赖 DeviceSheet / NoDeviceScreen 与 mock 的设备 store。
 * [OUTPUT]: 覆盖设备分组的展示与选择、空目录文案、关闭行为，以及无设备引导页的三步与自动轮询。
 * [POS]: 设备切换 sheet（原型 04）与安装引导页（原型 03）的回归。
 * [PROTOCOL]: 只有 availability === 'available' 的行可点；分组规则见 src/lib/device-groups.ts。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import type { DeviceEntry } from '../src/types';
import { DevicePlatformIcon } from '../src/components/DevicePlatformIcon';

/** 目录内容由每个用例自己改写；jest.mock 的工厂不能引用外部变量，故用 mock 前缀。 */
const mockState: { devices: DeviceEntry[] } = { devices: [] };

jest.mock('../src/store/devices', () => ({
  useDevices: () => ({
    devices: mockState.devices,
    loading: false,
    error: null,
    stale: false,
    updatedAt: 0,
    refresh: async () => undefined,
  }),
}));

// sheet 与引导页都用安全区定位；测试里没有 SafeAreaProvider，用官方 mock
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

import { DeviceSheet } from '../src/components/DeviceSheet';
import {
  DEVICE_WAIT_POLL_MS,
  NoDeviceScreen,
} from '../src/screens/NoDeviceScreen';

/** 一台设备的最小形状：只写界面会用到的字段。 */
function device(
  machineId: string,
  displayName: string,
  platform: string,
  availability: DeviceEntry['availability'],
  extra: Partial<DeviceEntry> = {},
): DeviceEntry {
  return {
    machineId,
    displayName,
    platform,
    arch: 'x64',
    deploymentMode: 'desktop_managed',
    status: availability === 'available' ? 'online' : 'offline',
    accessState: availability === 'remote_disabled' ? 'disabled' : 'enabled',
    executionSupported: availability !== 'no_execution',
    compatible: availability !== 'incompatible',
    lastSeenAt: null,
    availability,
    ...extra,
  };
}

const DEFAULT_DEVICES: DeviceEntry[] = [
  device('m1', '工作机 · MacBook Pro', 'darwin', 'available'),
  device('m2', '构建机 · Dell R760', 'linux', 'available'),
  device('m3', '备用机 · ThinkPad X1', 'win32', 'offline'),
  device('m4', '已撤销的机器', 'linux', 'revoked'),
  device('m5', '测试机 · Windows 11', 'win32', 'remote_disabled'),
  device('m6', '擎云 HM740', 'harmonyos', 'no_execution'),
  device('m7', '旧版客户端', 'darwin', 'incompatible'),
];

/** 按渲染顺序取出全部文字片段；嵌套 Text 的内容也落在它该在的位置。 */
function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (node === null || node === undefined || node === false) return;
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    if (typeof node === 'number') {
      out.push(String(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    walk((node as { children?: unknown }).children);
  };
  walk(tree.toJSON());
  return out;
}

/** 拼成一整段，用来断言「同一句里的空格与标点」也对。 */
function joined(tree: ReactTestRenderer.ReactTestRenderer): string {
  return texts(tree).join('');
}

function byTestID(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID);
}

function rowOf(tree: ReactTestRenderer.ReactTestRenderer, machineId: string) {
  return byTestID(tree, `device-sheet-item-${machineId}`)[0];
}

/** 组件与宿主节点会共用 testID，这里取带 onPress 的那一层。 */
function pressableOf(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
) {
  return tree.root.find(
    node =>
      node.props.testID === testID && typeof node.props.onPress === 'function',
  );
}

let mounted: ReactTestRenderer.ReactTestRenderer[] = [];

async function mount(
  node: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  mounted.push(tree);
  return tree;
}

beforeEach(() => {
  mockState.devices = DEFAULT_DEVICES;
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    for (const tree of mounted) tree.unmount();
  });
  mounted = [];
  jest.restoreAllMocks();
});

describe('DeviceSheet', () => {
  it('顶部有标题、说明与关闭按钮', async () => {
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const all = joined(tree);
    expect(all).toContain('切换设备');
    expect(all).toContain('任务在所选设备上执行，切换后会话列表随之更新。');
    expect(byTestID(tree, 'device-sheet-close').length).toBeGreaterThan(0);
  });

  it('分组顺序为 在线 → 离线 → 未开启远程访问，并带条数', async () => {
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const order = [
      ...new Set(
        tree.root
          .findAll(
            node =>
              typeof node.props.testID === 'string' &&
              node.props.testID.startsWith('device-sheet-group-'),
          )
          .map(node => node.props.testID as string),
      ),
    ];
    expect(order).toEqual([
      'device-sheet-group-available',
      'device-sheet-group-offline',
      'device-sheet-group-remote_disabled',
    ]);

    const all = texts(tree);
    expect(all).toEqual(
      expect.arrayContaining(['在线', '离线', '未开启远程访问']),
    );
    // 在线 2 台、离线 1 台、未开启远程 3 台；不支持执行的设备不计数。
    expect(all).toEqual(expect.arrayContaining(['2 台', '1 台', '3 台']));
  });

  it('已撤销保留在未开启组，不支持远程执行的设备被隐藏', async () => {
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const rowsIn = (kind: string): string[] => {
      const block = byTestID(tree, `device-sheet-block-${kind}`)[0];
      expect(block).toBeTruthy();
      const ids = block
        .findAll(node => typeof node.props.testID === 'string')
        .map(node => node.props.testID as string)
        .filter(testID => testID.startsWith('device-sheet-item-'));
      return [...new Set(ids)].map(testID =>
        testID.replace('device-sheet-item-', ''),
      );
    };

    // 已撤销 m4、版本不兼容 m7 与未开启远程 m5 同组；m6 隐藏。
    expect(rowsIn('remote_disabled').sort()).toEqual(['m4', 'm5', 'm7']);
    // 剩下的只有真离线 m3
    expect(rowsIn('offline').sort()).toEqual(['m3']);
  });

  it('每行是「设备名 + 平台 · 状态」', async () => {
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const all = texts(tree);
    expect(all).toContain('工作机 · MacBook Pro');
    expect(all).toContain('macOS · 在线');
    expect(all).toContain('Windows · 离线');
    expect(all).toContain('Linux · 已撤销');
    expect(all).toContain('Windows · 未开启远程访问');
    expect(all).not.toContain('HarmonyOS · 不支持远程执行');
    expect(byTestID(tree, 'device-sheet-item-m6')).toHaveLength(0);
    expect(all).toContain('macOS · 版本不兼容');
  });

  it('只剩手机等无执行能力设备时，展示可执行设备的空状态', async () => {
    mockState.devices = DEFAULT_DEVICES.filter(
      item => item.availability === 'no_execution',
    );
    const tree = await mount(
      <DeviceSheet onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    expect(byTestID(tree, 'device-sheet-empty').length).toBeGreaterThan(0);
    expect(byTestID(tree, 'device-sheet-group-remote_disabled')).toHaveLength(
      0,
    );
    expect(joined(tree)).not.toContain('不支持远程执行');
  });

  it('云电脑单独成组，副标题写「云电脑」并换用云图标', async () => {
    mockState.devices = [
      ...DEFAULT_DEVICES,
      device('m8', '云开发机', 'linux', 'available', { cloud: true }),
    ];
    const tree = await mount(
      <DeviceSheet machineId="m8" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const order = [
      ...new Set(
        tree.root
          .findAll(
            node =>
              typeof node.props.testID === 'string' &&
              node.props.testID.startsWith('device-sheet-group-'),
          )
          .map(node => node.props.testID as string),
      ),
    ];
    // 云电脑组排在在线组之前
    expect(order[0]).toBe('device-sheet-group-cloud');
    expect(joined(tree)).toContain('云电脑 · 在线');
    expect(rowOf(tree, 'm8').findByType(DevicePlatformIcon).props.cloud).toBe(
      true,
    );
    // 普通设备不受影响
    expect(
      rowOf(tree, 'm1').findByType(DevicePlatformIcon).props.cloud,
    ).toBeUndefined();
  });

  it('设备图标使用该设备上报的操作系统', async () => {
    const tree = await mount(
      <DeviceSheet onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    expect(
      rowOf(tree, 'm1').findByType(DevicePlatformIcon).props.platform,
    ).toBe('darwin');
    expect(
      rowOf(tree, 'm3').findByType(DevicePlatformIcon).props.platform,
    ).toBe('win32');
    expect(
      rowOf(tree, 'm4').findByType(DevicePlatformIcon).props.platform,
    ).toBe('linux');
  });

  it('当前设备那一行打勾', async () => {
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    const checks = (machineId: string) =>
      byTestID(tree, `device-sheet-check-${machineId}`).length > 0;

    expect(checks('m1')).toBe(true);
    expect(checks('m2')).toBe(false);
  });

  it('点在线设备调用 onSelect', async () => {
    const onSelect = jest.fn();
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={onSelect} onClose={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () => {
      pressableOf(tree, 'device-sheet-item-m2').props.onPress();
    });
    expect(onSelect).toHaveBeenCalledWith('m2');
  });

  it('不可连的设备灰掉且点不动', async () => {
    const onSelect = jest.fn();
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={onSelect} onClose={jest.fn()} />,
    );

    for (const machineId of ['m3', 'm4', 'm5', 'm7']) {
      const row = rowOf(tree, machineId);
      expect(row).toBeTruthy();
      // 不可交互的行渲染成 View：没有 onPress，也就不会抢走外层滚动
      expect(row.props.onPress).toBeUndefined();
      expect(row.props.accessibilityState.disabled).toBe(true);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('点关闭按钮调用 onClose（退场动画由原生 sheet 负责）', async () => {
    const onClose = jest.fn();
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={onClose} />,
    );

    await ReactTestRenderer.act(async () => {
      pressableOf(tree, 'device-sheet-close').props.onPress();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('目录为空时给出去哪里加设备的说明', async () => {
    mockState.devices = [];
    const tree = await mount(
      <DeviceSheet machineId="m1" onSelect={jest.fn()} onClose={jest.fn()} />,
    );
    expect(joined(tree)).toContain(
      '还没有可执行设备 · 在电脑上安装并登录 MonkeyAI 后会自动出现在这里',
    );
    expect(byTestID(tree, 'device-sheet-group-available')).toHaveLength(0);
  });
});

describe('NoDeviceScreen', () => {
  const noop = () => undefined;

  it('展示标题、说明与三步指引', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl="http://115.159.57.250"
        deviceCount={0}
        onRefresh={noop}
        onBack={noop}
      />,
    );
    const all = joined(tree);
    expect(all).toContain('安装桌面端');
    expect(all).toContain(
      'MonkeyAI 的手机 APP 通过远程连接到桌面端执行任务，请先在你的电脑上安装 MonkeyAI 并开启远程访问。',
    );
    expect(all).toContain('01');
    expect(all).toContain('02');
    expect(all).toContain('03');
    expect(all).toContain('到 work.baizhi.cloud 下载并安装桌面端');
    expect(all).toContain('支持 Windows 10+、macOS 13+、主流 Linux 版本');
    expect(all).toContain('登录相同帐号');
    expect(all).toContain(
      '在电脑端输入当前服务器地址 http://115.159.57.250 并登录相同帐号',
    );
    expect(all).toContain('开启电脑端远程访问');
    expect(all).toContain(
      '在电脑端「设置 · 设备」页面勾选「允许其他设备远程访问」',
    );
  });

  it('没有服务器地址时不显示那一句', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl=""
        deviceCount={0}
        onRefresh={noop}
        onBack={noop}
      />,
    );
    expect(joined(tree)).not.toContain('在电脑端输入当前服务器地址');
  });

  it('没有可连设备时说明「还没有可远程访问的设备」，不说 N 台可用', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl=""
        deviceCount={3}
        onRefresh={noop}
        onBack={noop}
      />,
    );
    // 不能说「3 台可用」：这一页的前提就是「一台可用的都没有」
    expect(joined(tree)).toContain('已发现');
    expect(joined(tree)).toContain('3');
    expect(joined(tree)).not.toContain('3 台可用');
  });

  it('进页面自动检测一次，随后按间隔轮询', async () => {
    jest.useFakeTimers();
    const onRefresh = jest.fn();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    try {
      await ReactTestRenderer.act(async () => {
        tree = ReactTestRenderer.create(
          <NoDeviceScreen
            serverUrl=""
            deviceCount={0}
            onRefresh={onRefresh}
            onBack={noop}
          />,
        );
      });
      // 挂载即拉一次：切进来时手上的目录可能已经很旧
      expect(onRefresh).toHaveBeenCalledTimes(1);

      await ReactTestRenderer.act(async () => {
        jest.advanceTimersByTime(DEVICE_WAIT_POLL_MS * 3);
      });
      // 三轮之后累计 4 次（含首次）
      expect(onRefresh).toHaveBeenCalledTimes(4);
    } finally {
      await ReactTestRenderer.act(async () => {
        tree.unmount();
      });
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('不再提供手动刷新按钮：装完自动检测即可', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl=""
        deviceCount={0}
        onRefresh={noop}
        onBack={noop}
      />,
    );
    // 这两个按钮要求用户回头点一次，而页面本来就能自己发现设备
    expect(
      tree.root.findAll(node => node.props.testID === 'no-device-refresh'),
    ).toHaveLength(0);
    expect(
      tree.root.findAll(node => node.props.testID === 'no-device-guide'),
    ).toHaveLength(0);
    expect(joined(tree)).toContain('自动检测');
  });

  it('返回按钮触发 onBack', async () => {
    const onBack = jest.fn();
    const tree = await mount(
      <NoDeviceScreen
        serverUrl=""
        deviceCount={0}
        onRefresh={noop}
        onBack={onBack}
      />,
    );

    await ReactTestRenderer.act(async () => {
      pressableOf(tree, 'no-device-back').props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('NoDeviceScreen 的两种状态', () => {
  const noop = () => undefined;

  it('一台设备都没有：标题是「安装桌面端」，三步都没有完成标记', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl=""
        deviceCount={0}
        state="setup"
        onRefresh={noop}
        onBack={noop}
      />,
    );
    const all = joined(tree);
    expect(all).toContain('安装桌面端');
    expect(all).toContain('01');
    expect(all).toContain('02');
    expect(all).toContain('03');
    expect(byTestID(tree, 'no-device-step-01-done')).toHaveLength(0);
  });

  it('设备装了但没开远程访问：标题改成「开启桌面端远程访问」，前两步打勾', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl="https://work.chaitin.net"
        deviceCount={2}
        state="enable"
        onRefresh={noop}
        onBack={noop}
      />,
    );
    const all = joined(tree);
    expect(all).toContain('开启桌面端远程访问');
    expect(all).toContain('已经检测到你的电脑');
    // 前两步换成绿勾，第三步仍是编号
    expect(byTestID(tree, 'no-device-step-01-done').length).toBeGreaterThan(0);
    expect(byTestID(tree, 'no-device-step-02-done').length).toBeGreaterThan(0);
    expect(byTestID(tree, 'no-device-step-03-done')).toHaveLength(0);
  });

  it('已完成的前两步整行铺浅绿底，第三步保持透明', async () => {
    const tree = await mount(
      <NoDeviceScreen
        serverUrl="https://work.chaitin.net"
        deviceCount={1}
        state="enable"
        onRefresh={noop}
        onBack={noop}
      />,
    );
    /** 取某一行的容器样式；done 态的行 testID 带 -done 后缀 */
    const backgroundOf = (id: string) => {
      const node = tree.root.findAll(
        item => item.props.testID === id && typeof item.type === 'string',
      )[0];
      return StyleSheet.flatten(node.props.style)?.backgroundColor;
    };

    // 与编号徽标同一族色：勾只是小标记，底色才让「已完成」成片读出来
    expect(backgroundOf('no-device-step-01-done')).toBeTruthy();
    expect(backgroundOf('no-device-step-02-done')).toBeTruthy();
    expect(backgroundOf('no-device-step-03')).toBeUndefined();
  });

  /*
    用户在电脑上装完桌面端、还没开远程访问的那一刻：
    轮询把目录拉回来，state 从 setup 变成 enable，同一页要原地换成新文案。
    这里直接改 props 重渲染，等价于 App 里 entryState 变化后传下来的新值。
  */
  it('轮询发现「装了但没开远程访问」时，同一页原地更新文案与打勾', async () => {
    const noopLocal = () => undefined;
    const tree = await mount(
      <NoDeviceScreen
        serverUrl="https://work.chaitin.net"
        deviceCount={0}
        state="setup"
        onRefresh={noopLocal}
        onBack={noopLocal}
      />,
    );

    // 起始：等安装，三步都没勾
    expect(joined(tree)).toContain('安装桌面端');
    expect(byTestID(tree, 'no-device-step-01-done')).toHaveLength(0);
    expect(joined(tree)).toContain('正在等待设备上线');

    // 目录变了：装好了但远程访问没开
    await ReactTestRenderer.act(async () => {
      tree.update(
        <NoDeviceScreen
          serverUrl="https://work.chaitin.net"
          deviceCount={1}
          state="enable"
          onRefresh={noopLocal}
          onBack={noopLocal}
        />,
      );
    });

    const after = joined(tree);
    expect(after).toContain('开启桌面端远程访问');
    expect(after).toContain('已经检测到你的电脑');
    expect(after).not.toContain('请先在你的电脑上安装 MonkeyAI');
    expect(byTestID(tree, 'no-device-step-01-done').length).toBeGreaterThan(0);
    expect(byTestID(tree, 'no-device-step-02-done').length).toBeGreaterThan(0);
    expect(byTestID(tree, 'no-device-step-03-done')).toHaveLength(0);
    // 状态条也从「等待上线」换成「已发现 N 台」
    expect(after).toContain('已发现');
  });
});
