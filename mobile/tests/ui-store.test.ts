/**
 * [INPUT]: 依赖 store/ui 的偏好读写与 AsyncStorage 的 jest 实现。
 * [OUTPUT]: 覆盖任务分组折叠状态的落盘、读回与坏数据兜底。
 * [POS]: 「记住展开/收起」的回归；只放内存的话冷启动会回到默认。
 * [PROTOCOL]: 存储键见 src/store/ui.ts 的 UI_KEYS，改键名等于让用户回到默认。
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  UI_KEYS,
  accountKeyOf,
  bindAccountKey,
  loadUI,
  resetUIForTests,
  setActiveMachineId,
  setChatAlignTop,
  setMessageAnchorBubble,
  setMotionReduced,
  setMotionReducedAuto,
  setSessionGroupCollapsed,
  uiSnapshot,
} from '../src/store/ui';

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
});

describe('对话顶部对齐', () => {
  it('默认打开：老用户没有这个键时也从顶部排', async () => {
    expect(uiSnapshot().chatAlignTop).toBe(true);
    await loadUI();
    expect(uiSnapshot().chatAlignTop).toBe(true);
  });

  it('关掉后能读回，且明确写的是关闭', async () => {
    setChatAlignTop(false);
    expect(uiSnapshot().chatAlignTop).toBe(false);
    expect(await AsyncStorage.getItem(UI_KEYS.chatAlignTop)).toBe('0');

    resetUIForTests();
    await loadUI();
    expect(uiSnapshot().chatAlignTop).toBe(false);
  });

  it('打开时写 1，重复设置不产生新对象', async () => {
    const before = uiSnapshot();
    setChatAlignTop(true);
    expect(uiSnapshot()).toBe(before);
    expect(await AsyncStorage.getItem(UI_KEYS.chatAlignTop)).toBeNull();

    setChatAlignTop(false);
    setChatAlignTop(true);
    expect(await AsyncStorage.getItem(UI_KEYS.chatAlignTop)).toBe('1');
  });
});

describe('消息定位气泡', () => {
  it('默认打开：老用户没有这个键时也显示', async () => {
    expect(uiSnapshot().messageAnchorBubble).toBe(true);
    await loadUI();
    expect(uiSnapshot().messageAnchorBubble).toBe(true);
  });

  it('关掉后能读回，且明确写的是关闭', async () => {
    setMessageAnchorBubble(false);
    expect(uiSnapshot().messageAnchorBubble).toBe(false);
    expect(await AsyncStorage.getItem(UI_KEYS.messageAnchorBubble)).toBe(
      '0',
    );

    resetUIForTests();
    await loadUI();
    expect(uiSnapshot().messageAnchorBubble).toBe(false);
  });

  it('打开时写 1，重复设置不产生新对象', async () => {
    const before = uiSnapshot();
    setMessageAnchorBubble(true);
    expect(uiSnapshot()).toBe(before);
    expect(await AsyncStorage.getItem(UI_KEYS.messageAnchorBubble)).toBeNull();

    setMessageAnchorBubble(false);
    setMessageAnchorBubble(true);
    expect(await AsyncStorage.getItem(UI_KEYS.messageAnchorBubble)).toBe('1');
  });
});

describe('任务分组折叠状态', () => {
  it('默认没有任何覆盖，各组用自带默认值', () => {
    expect(uiSnapshot().sessionGroupsCollapsed).toEqual({});
  });

  it('写入后立刻在快照里可见', () => {
    setSessionGroupCollapsed('earlier', false);
    expect(uiSnapshot().sessionGroupsCollapsed.earlier).toBe(false);
  });

  it('落盘后重新读回仍然是同一个值', async () => {
    setSessionGroupCollapsed('today', true);
    setSessionGroupCollapsed('earlier', false);

    // 模拟冷启动：清内存状态与已加载标记后再读盘
    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().sessionGroupsCollapsed).toEqual({
      today: true,
      earlier: false,
    });
  });

  it('同一个值重复设置不产生新对象', () => {
    setSessionGroupCollapsed('week', true);
    const before = uiSnapshot();
    setSessionGroupCollapsed('week', true);
    expect(uiSnapshot()).toBe(before);
  });

  it('坏数据只影响折叠状态，不影响其它偏好', async () => {
    await AsyncStorage.setItem(UI_KEYS.sessionGroups, '{不是 json');
    await AsyncStorage.setItem(UI_KEYS.themeMode, 'light');

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().sessionGroupsCollapsed).toEqual({});
    expect(uiSnapshot().themeMode).toBe('light');
  });

  it('非布尔的条目被丢掉', async () => {
    await AsyncStorage.setItem(
      UI_KEYS.sessionGroups,
      JSON.stringify({ today: true, yesterday: 'yes', week: 1 }),
    );

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().sessionGroupsCollapsed).toEqual({ today: true });
  });
});

describe('精简动效的自动检测与手动覆盖', () => {
  it('自动开启不标记为用户手动设置，冷启动仍读回', async () => {
    setMotionReducedAuto(true);
    expect(uiSnapshot().motionReduced).toBe(true);
    expect(uiSnapshot().motionReducedUserSet).toBe(false);

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().motionReduced).toBe(true);
    expect(uiSnapshot().motionReducedUserSet).toBe(false);
  });

  it('用户手动改过之后，自动检测不能再覆盖', () => {
    setMotionReduced(false);
    expect(uiSnapshot().motionReducedUserSet).toBe(true);

    setMotionReducedAuto(true);
    expect(uiSnapshot().motionReduced).toBe(false);
  });

  it('手动选择会落盘，冷启动后仍然阻止自动覆盖', async () => {
    setMotionReduced(true);

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().motionReduced).toBe(true);
    expect(uiSnapshot().motionReducedUserSet).toBe(true);
  });

  it('旧版本没有用户标记时，已存的值按手动设置处理', async () => {
    await AsyncStorage.setItem(UI_KEYS.motionReduced, '0');

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().motionReduced).toBe(false);
    expect(uiSnapshot().motionReducedUserSet).toBe(true);
  });
});

describe('记住的设备与账号绑定', () => {
  const A = accountKeyOf('https://work.chaitin.net', 'user-a');
  const B = accountKeyOf('https://work.chaitin.net', 'user-b');

  it('账号键归一：服务器小写、去尾斜杠，用户不同就是不同键', () => {
    expect(accountKeyOf('https://Work.Chaitin.Net/', 'user-a')).toBe(A);
    expect(A).not.toBe(B);
  });

  it('同一账号内换设备不受影响', () => {
    bindAccountKey(A);
    setActiveMachineId('machine-1');
    bindAccountKey(A);
    expect(uiSnapshot().activeMachineId).toBe('machine-1');
  });

  it('换账号会清掉上一个账号记住的设备', () => {
    // 设备是账号下的资源：留着别人的 machineId 会拿不到票（device_not_found）
    bindAccountKey(A);
    setActiveMachineId('machine-of-a');

    bindAccountKey(B);
    expect(uiSnapshot().activeMachineId).toBeNull();
    expect(uiSnapshot().activeMachineAccount).toBe(B);
  });

  it('退出登录同样清掉设备', () => {
    bindAccountKey(A);
    setActiveMachineId('machine-of-a');
    bindAccountKey(null);
    expect(uiSnapshot().activeMachineId).toBeNull();
  });

  it('清掉设备会落盘，冷启动不会把它读回来', async () => {
    bindAccountKey(A);
    setActiveMachineId('machine-of-a');
    bindAccountKey(B);

    resetUIForTests();
    await loadUI();

    expect(uiSnapshot().activeMachineId).toBeNull();
    expect(uiSnapshot().activeMachineAccount).toBe(B);
  });

  it('同一账号冷启动仍然记得上次的设备', async () => {
    bindAccountKey(A);
    setActiveMachineId('machine-of-a');

    // 模拟重启：内存清空，磁盘保留
    resetUIForTests();
    await loadUI();
    bindAccountKey(A);

    expect(uiSnapshot().activeMachineId).toBe('machine-of-a');
  });
});
