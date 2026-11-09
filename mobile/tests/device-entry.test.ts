/**
 * [INPUT]: 依赖 src/lib/device-entry 的纯函数与 src/types 的 DeviceEntry。
 * [OUTPUT]: 覆盖「装没装」「开没开远程访问」「在不在线」三种组合派生出的入口状态。
 * [POS]: 入口判定的回归；判错会把用户送进「安装桌面端」而不是他自己的任务列表。
 * [PROTOCOL]: 判定顺序见 device-entry.ts 的注释；改顺序必须同步这里的用例。
 */

import {
  deviceEntryState,
  pickOfflineMachine,
} from '../src/lib/device-entry';
import type { DeviceAvailability, DeviceEntry } from '../src/types';

function device(
  machineId: string,
  patch: Partial<DeviceEntry> = {},
): DeviceEntry {
  const base: DeviceEntry = {
    machineId,
    displayName: machineId,
    platform: 'darwin',
    arch: 'arm64',
    deploymentMode: 'desktop_managed',
    status: 'online',
    accessState: 'enabled',
    executionSupported: true,
    compatible: true,
    lastSeenAt: '2026-10-29T04:00:00Z',
    availability: 'available' as DeviceAvailability,
    ...patch,
  };
  return base;
}

describe('deviceEntryState', () => {
  it('目录为空 → setup（装桌面端）', () => {
    expect(deviceEntryState([])).toBe('setup');
  });

  it('有设备全都开了远程访问且在线 → online', () => {
    expect(deviceEntryState([device('a'), device('b')])).toBe('online');
  });

  it('有开了远程访问的设备但都离线 → offline（走离线可读）', () => {
    expect(
      deviceEntryState([
        device('a', { status: 'offline' }),
        device('b', { status: 'offline' }),
      ]),
    ).toBe('offline');
  });

  it('装了但没开远程访问 → enable（只差最后一步）', () => {
    expect(
      deviceEntryState([
        device('a', { accessState: 'disabled', status: 'offline' }),
        device('b', { accessState: 'disabled', status: 'online' }),
      ]),
    ).toBe('enable');
  });

  it('装了没开 + 装了开了但离线 → offline，不是 enable', () => {
    // 有能用的设备在目录里，只是当前离线；不该让用户以为全都没开开关
    expect(
      deviceEntryState([
        device('a', { accessState: 'disabled', status: 'online' }),
        device('b', { status: 'offline' }),
      ]),
    ).toBe('offline');
  });

  it('一台在线、一台离线 → online', () => {
    expect(deviceEntryState([device('a'), device('b', { status: 'offline' })])).toBe(
      'online',
    );
  });

  /*
    实测：电脑上关掉「允许其他设备远程访问」后，服务端回的是
    access_state='revoked'（不是 'disabled'），availability 也变成 revoked。
    这类设备必须判成 enable —— 用户明明装好了、也登录了同一账号，
    只是关了个开关；判成 setup 会让他以为要从头装一遍。
  */
  it('设备被撤销授权（关掉远程访问）→ enable，不是 setup', () => {
    expect(
      deviceEntryState([
        device('a', { accessState: 'revoked', status: 'revoked' }),
        device('b', { accessState: 'revoked', status: 'revoked' }),
      ]),
    ).toBe('enable');
  });

  it('目录为空才是 setup', () => {
    expect(deviceEntryState([])).toBe('setup');
  });

  it('设备不支持远程执行 → setup', () => {
    expect(deviceEntryState([device('a', { executionSupported: false })])).toBe('setup');
  });

  /*
    真实设备实测：关掉远程访问后，服务端不再下发协议版本，protocols 变 {}，
    于是 compatible=false。这种设备必须算「装了、只是没开开关」，
    不能因为不兼容就退回「安装桌面端」——用户明明装好了。
  */
  it('关了远程访问导致协议版本缺失，仍判成 enable 而不是 setup', () => {
    expect(
      deviceEntryState([
        device('a', {
          accessState: 'disabled',
          compatible: false,
          status: 'offline',
          availability: 'remote_disabled',
        }),
      ]),
    ).toBe('enable');
  });

  it('不支持执行能力的设备即使协议缺失也是 setup', () => {
    expect(
      deviceEntryState([
        device('a', { executionSupported: false, compatible: false }),
      ]),
    ).toBe('setup');
  });
});

describe('pickOfflineMachine', () => {
  it('优先用上次选中的那台', () => {
    const devices = [
      device('a', { status: 'offline', lastSeenAt: '2026-10-29T03:00:00Z' }),
      device('b', { status: 'offline', lastSeenAt: '2026-10-29T05:00:00Z' }),
    ];
    expect(pickOfflineMachine(devices, 'a')).toBe('a');
  });

  it('上次那台不在了就取最近在线的', () => {
    const devices = [
      device('a', { status: 'offline', lastSeenAt: '2026-10-29T03:00:00Z' }),
      device('b', { status: 'offline', lastSeenAt: '2026-10-29T05:00:00Z' }),
    ];
    expect(pickOfflineMachine(devices, 'gone')).toBe('b');
  });

  it('没有开远程访问的设备时返回 null（不该进离线任务页）', () => {
    expect(
      pickOfflineMachine([device('a', { accessState: 'disabled' })], null),
    ).toBeNull();
  });

  it('lastSeenAt 缺失或非法时不影响选择', () => {
    const devices = [
      device('a', { status: 'offline', lastSeenAt: null }),
      device('b', { status: 'offline', lastSeenAt: 'not-a-date' }),
    ];
    expect(pickOfflineMachine(devices, null)).toBe('a');
  });
});
