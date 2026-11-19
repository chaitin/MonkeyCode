/**
 * [INPUT]: 依赖 src/lib/device-groups 的纯函数。
 * [OUTPUT]: 覆盖四组切分、组顺序、云电脑单独成组、空组省略与组内稳定排序。
 * [POS]: 设备切换 sheet 分组的回归；组顺序写错会让用户先看到一堆离线设备。
 * [PROTOCOL]: 组顺序与 availability 映射见 src/lib/device-groups.ts。
 */

import { DEVICE_GROUP_TITLE, groupDevices } from '../src/lib/device-groups';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
import type { DeviceAvailability, DeviceEntry } from '../src/types';

function device(
  name: string,
  availability: DeviceAvailability,
  overrides: Partial<DeviceEntry> = {},
): DeviceEntry {
  return {
    machineId: `id-${name}`,
    displayName: name,
    platform: 'linux',
    availability,
    executionSupported: true,
    compatible: true,
    ...overrides,
  } as DeviceEntry;
}

// 文案来自 i18n；这组断言写的是简中原文。
beforeAll(() => {
  installLocales();
});
beforeEach(() => {
  setLocale('zh-CN');
});

describe('groupDevices', () => {
  it('组顺序是 在线 → 离线 → 未开启远程访问', () => {
    const groups = groupDevices([
      device('c', 'remote_disabled'),
      device('a', 'available'),
      device('b', 'offline'),
    ]);
    expect(groups.map(group => group.kind)).toEqual([
      'available',
      'offline',
      'remote_disabled',
    ]);
  });

  it('组标题就是 sheet 里的四个词', () => {
    expect(DEVICE_GROUP_TITLE.available()).toBe('在线');
    expect(DEVICE_GROUP_TITLE.offline()).toBe('离线');
    expect(DEVICE_GROUP_TITLE.remote_disabled()).toBe('未开启远程访问');
    expect(DEVICE_GROUP_TITLE.cloud()).toBe('云电脑');
  });

  it('在线云电脑单独成组，并排在在线组之前', () => {
    const groups = groupDevices([
      device('local', 'available'),
      device('cloud-a', 'available', { cloud: true }),
      device('cloud-b', 'available', { cloud: true }),
      device('o', 'offline'),
    ]);
    expect(groups.map(group => group.kind)).toEqual([
      'cloud',
      'available',
      'offline',
    ]);
    expect(groups[0].title).toBe('云电脑');
    expect(groups[0].devices.map(item => item.displayName)).toEqual([
      'cloud-a',
      'cloud-b',
    ]);
    // 普通在线设备不受影响
    expect(groups[1].devices.map(item => item.displayName)).toEqual(['local']);
  });

  it('离线云电脑留在离线组，不占云电脑组标题', () => {
    const groups = groupDevices([
      device('cloud-off', 'offline', { cloud: true }),
      device('cloud-on', 'available', { cloud: true }),
    ]);
    expect(groups.map(group => group.kind)).toEqual(['cloud', 'offline']);
    expect(groups[1].devices.map(item => item.displayName)).toEqual([
      'cloud-off',
    ]);
  });

  it('无执行能力的云电脑不进入任何分组', () => {
    const groups = groupDevices([
      device('cloud-phone', 'no_execution', {
        cloud: true,
        executionSupported: false,
      }),
    ]);
    expect(groups).toEqual([]);
  });

  it('空组不出现，避免「离线 0 台」这种空标题', () => {
    const groups = groupDevices([device('a', 'available')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe('available');
  });

  it('已撤销、版本不兼容与未开启远程访问同组，隐藏无执行能力设备', () => {
    // 共同点：远程访问这条路没通，要人去电脑上处理（改设置或升级客户端）
    const groups = groupDevices([
      device('r', 'revoked'),
      device('n', 'no_execution'),
      device('d', 'remote_disabled'),
      device('i', 'incompatible'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe('remote_disabled');
    expect(groups[0].devices.map(item => item.displayName)).toEqual([
      'd',
      'i',
      'r',
    ]);
  });

  it('不支持执行的设备不进入任何分组和计数，即使状态是离线或已撤销', () => {
    const groups = groupDevices([
      device('phone', 'no_execution'),
      device('tablet', 'offline', { executionSupported: false }),
      device('mobile', 'revoked', { executionSupported: false }),
      device('computer', 'remote_disabled'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].devices.map(item => item.displayName)).toEqual([
      'computer',
    ]);
    expect(groups[0].caption).toBe('1 台');
    expect(groupDevices([device('only-phone', 'no_execution')])).toEqual([]);
  });

  it('只有离线单独成组', () => {
    const groups = groupDevices([device('o', 'offline')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe('offline');
  });

  it('未开启远程单独成组，不混进离线', () => {
    const groups = groupDevices([
      device('off', 'offline'),
      device('rd', 'remote_disabled'),
    ]);
    const kinds = groups.map(group => group.kind);
    expect(kinds).toContain('offline');
    expect(kinds).toContain('remote_disabled');
    const offline = groups.find(group => group.kind === 'offline');
    expect(offline?.devices.map(item => item.displayName)).toEqual(['off']);
  });

  it('组内按名字排序，不随输入顺序变动', () => {
    const forward = groupDevices([
      device('alpha', 'available'),
      device('beta', 'available'),
      device('gamma', 'available'),
    ]);
    const reversed = groupDevices([
      device('gamma', 'available'),
      device('beta', 'available'),
      device('alpha', 'available'),
    ]);
    expect(forward[0].devices.map(d => d.displayName)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    expect(reversed[0].devices.map(d => d.displayName)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
  });

  it('名字相同用 machineId 兜底，顺序仍然稳定', () => {
    const a = device('same', 'offline', { machineId: 'id-1' });
    const b = device('same', 'offline', { machineId: 'id-2' });
    expect(groupDevices([b, a])[0].devices.map(d => d.machineId)).toEqual([
      'id-1',
      'id-2',
    ]);
  });

  it('没有名字时用 machineId 参与排序', () => {
    const groups = groupDevices([
      device('', 'available', { machineId: 'zzz' }),
      device('', 'available', { machineId: 'aaa' }),
    ]);
    expect(groups[0].devices.map(d => d.machineId)).toEqual(['aaa', 'zzz']);
  });

  it('每组都带「N 台」计数', () => {
    const groups = groupDevices([
      device('a', 'available'),
      device('b', 'available'),
      device('c', 'offline'),
    ]);
    expect(groups[0].caption).toBe('2 台');
    expect(groups[1].caption).toBe('1 台');
  });

  it('空输入返回空数组', () => {
    expect(groupDevices([])).toEqual([]);
  });

  it('不修改传入的数组', () => {
    const input = [device('b', 'available'), device('a', 'available')];
    const copy = [...input];
    groupDevices(input);
    expect(input).toEqual(copy);
  });
});
