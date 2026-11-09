/**
 * [INPUT]: 依赖 store/ui 的侧栏折叠持久化、ui/drawer-motion 的动效参数与 lib/time。
 * [OUTPUT]: 覆盖 T1（侧栏项目折叠按作用域持久化）、T7（安卓弹簧更快）、
 *           T17（淡出阈值 80%）、T8（消息时间跨天补日期）。
 * [POS]: 这批是纯逻辑回归，不需要渲染；界面接线由 drawer-tasks / assistant 测试覆盖。
 * [PROTOCOL]: 折叠状态的键必须带 scope（服务器 + 账号 + 设备），否则换账号会串值。
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  loadUI,
  resetUIForTests,
  setDrawerProjectCollapsed,
  uiSnapshot,
} from '../src/store/ui';
import {
  DRAWER_FADE_START,
  drawerEffectProgress,
  drawerFadeProgress,
  drawerSpringConfig,
} from '../src/ui/drawer-motion';
import { messageClock, startOfLocalDay } from '../src/lib/time';

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
});

/** 等一次微任务 + 宏任务，让 fire-and-forget 的 setItem 真正落到内存存储上。 */
async function flushWrites(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

describe('T1 侧栏项目折叠持久化', () => {
  const SCOPE_A = 'https://a.test#u1#machine-1';
  const SCOPE_B = 'https://a.test#u1#machine-2';

  it('默认没有任何记录，侧栏按展开处理', () => {
    expect(uiSnapshot().drawerProjectsCollapsed).toEqual({});
  });

  it('写入后立刻可见，并且落盘读回仍然是同一个值', async () => {
    setDrawerProjectCollapsed(SCOPE_A, 'p-1', true);
    expect(uiSnapshot().drawerProjectsCollapsed[SCOPE_A]).toEqual({
      'p-1': true,
    });

    // 写盘是 fire-and-forget，先让那一次 setItem 落地再模拟冷启动
    await flushWrites();
    await loadUI();
    expect(uiSnapshot().drawerProjectsCollapsed[SCOPE_A]).toEqual({
      'p-1': true,
    });
  });

  it('同一账号下的另一台设备各记各的，不串值', () => {
    setDrawerProjectCollapsed(SCOPE_A, 'p-1', true);
    expect(uiSnapshot().drawerProjectsCollapsed[SCOPE_B]).toBeUndefined();
    // 换设备后同一个项目 id 仍然按展开处理
    setDrawerProjectCollapsed(SCOPE_B, 'p-1', false);
    expect(uiSnapshot().drawerProjectsCollapsed).toEqual({
      [SCOPE_A]: { 'p-1': true },
      [SCOPE_B]: { 'p-1': false },
    });
  });

  it('同一值重复设置不产生新对象', () => {
    setDrawerProjectCollapsed(SCOPE_A, 'p-1', true);
    const before = uiSnapshot();
    setDrawerProjectCollapsed(SCOPE_A, 'p-1', true);
    expect(uiSnapshot()).toBe(before);
  });

  it('空 scope / 空 projectId 直接忽略，不写脏数据', () => {
    setDrawerProjectCollapsed('', 'p-1', true);
    setDrawerProjectCollapsed(SCOPE_A, '', true);
    expect(uiSnapshot().drawerProjectsCollapsed).toEqual({});
  });

  it('坏数据只丢折叠状态，其它偏好照常读回', async () => {
    await AsyncStorage.setItem('ui.drawerProjects', '{不是 json');
    await AsyncStorage.setItem('ui.themeMode', 'dark');
    resetUIForTests();
    await loadUI();
    expect(uiSnapshot().drawerProjectsCollapsed).toEqual({});
    expect(uiSnapshot().themeMode).toBe('dark');
  });

  it('非对象的层与非布尔的项都被丢掉', async () => {
    resetUIForTests();
    await AsyncStorage.setItem(
      'ui.drawerProjects',
      JSON.stringify({
        [SCOPE_A]: { 'p-1': true, 'p-2': 'yes' },
        [SCOPE_B]: 'nope',
      }),
    );
    resetUIForTests();
    await loadUI();
    expect(uiSnapshot().drawerProjectsCollapsed).toEqual({
      [SCOPE_A]: { 'p-1': true },
    });
  });
});

describe('T7 安卓侧栏弹簧更快', () => {
  it('安卓刚度更高、惯量更低，落位更快', () => {
    const android = drawerSpringConfig('android');
    const other = drawerSpringConfig('ios');
    expect(android.stiffness).toBeGreaterThan(other.stiffness);
    expect(android.mass).toBeLessThan(other.mass);
    // 仍然要 overshootClamping：回弹过头会把输入框晃出屏幕
    expect(android.overshootClamping).toBe(true);
  });

  it('其它平台沿用原来那组参数', () => {
    expect(drawerSpringConfig('ios')).toEqual({
      damping: 30,
      stiffness: 280,
      mass: 1,
      overshootClamping: true,
    });
  });
});

describe('T17 拉到 80% 才开始变淡', () => {
  it('阈值之前效果恒为 0', () => {
    for (const p of [0, 0.2, 0.5, 0.79, DRAWER_FADE_START]) {
      expect(drawerFadeProgress(p)).toBe(0);
    }
  });

  it('阈值之后单调递增，末端仍然到 1', () => {
    const values = [0.8, 0.85, 0.9, 0.95, 1].map(drawerFadeProgress);
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(1);
    for (let i = 1; i < values.length; i++)
      expect(values[i]).toBeGreaterThan(values[i - 1]);
  });

  it('阈值前不再像原来的指数曲线那样提前变淡', () => {
    // 旧曲线 p=0.5 时已经有 0.18 的效果，这就是「刚拉一点就发灰」的来源
    expect(drawerEffectProgress(0.5)).toBeGreaterThan(0.1);
    expect(drawerFadeProgress(0.5)).toBe(0);
  });
});

describe('T8 消息时间跨天补日期', () => {
  const now = new Date(2026, 10, 6, 15, 30, 0).getTime();

  it('今天的消息只给时分', () => {
    expect(messageClock(new Date(2026, 10, 6, 9, 5).getTime(), now)).toBe(
      '09:05',
    );
  });

  it('昨天写「昨天」，更早写日期', () => {
    expect(messageClock(new Date(2026, 10, 5, 23, 59).getTime(), now)).toBe(
      '昨天 23:59',
    );
    expect(messageClock(new Date(2026, 10, 1, 8, 0).getTime(), now)).toBe(
      '11月1日 08:00',
    );
  });

  it('跨年补年份，跨年的「昨天」仍然是昨天', () => {
    const newYear = new Date(2027, 0, 1, 0, 30).getTime();
    expect(messageClock(new Date(2026, 11, 31, 23, 0).getTime(), newYear)).toBe(
      '昨天 23:00',
    );
    expect(messageClock(new Date(2025, 11, 31, 23, 0).getTime(), newYear)).toBe(
      '2025年12月31日 23:00',
    );
  });

  it('时间戳不可用返回空串，不显示 Invalid Date', () => {
    expect(messageClock(0, now)).toBe('');
    expect(messageClock(Number.NaN, now)).toBe('');
  });

  it('跨天按自然日算，不是按 24 小时', () => {
    // 00:05 与前一天 23:55 只差 10 分钟，但属于两天
    const justAfterMidnight = new Date(2026, 10, 6, 0, 5).getTime();
    expect(
      messageClock(new Date(2026, 10, 5, 23, 55).getTime(), justAfterMidnight),
    ).toBe('昨天 23:55');
    expect(startOfLocalDay(justAfterMidnight)).toBe(
      new Date(2026, 10, 6).getTime(),
    );
  });
});
