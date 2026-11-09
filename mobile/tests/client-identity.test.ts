/**
 * [INPUT]: 依赖 src/lib/client-info 与 src/lib/endpoint-id，存储用内存实现。
 * [OUTPUT]: 覆盖平台映射（鸿蒙不上报）、字段兜底、machine_id 的稳定性与自愈。
 * [POS]: 设备身份回归；machine_id 每次安装只能生成一次，否则后台会当成新设备。
 */

import { describeMobileClient } from '../src/lib/client-info';
import {
  isMachineId,
  loadOrCreateMachineId,
  MACHINE_ID_KEY,
} from '../src/lib/endpoint-id';
import type { KeyValueStore } from '../src/lib/secure-store';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & {
  dump(): Record<string, string>;
} {
  const map = new Map(Object.entries(initial));
  return {
    getItem: async key => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async key => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map),
  };
}

describe('客户端描述', () => {
  it('iOS 映射为小写 ios，并带 client_type=mobile', () => {
    const info = describeMobileClient({ os: 'ios', version: '1.0.0' });
    expect(info).toMatchObject({
      platform: 'ios',
      client_type: 'mobile',
      client_version: '1.0.0',
      client_name: 'MonkeyAI Mobile',
      channel: 'appstore',
    });
  });

  it('iOS 使用原生设备名称和系统版本，不再固定写 iPhone', () => {
    expect(
      describeMobileClient({
        os: 'ios',
        ios: { deviceName: 'iPhone 17 Pro', osVersion: '26.5' },
      }),
    ).toMatchObject({
      device_name: 'iPhone 17 Pro',
      os_version: '26.5',
      platform: 'ios',
    });
  });

  it('Android 映射为小写 android', () => {
    const info = describeMobileClient({ os: 'android', version: '1.0.0' });
    expect(info?.platform).toBe('android');
    expect(info?.channel).toBe('playstore');
  });

  it('鸿蒙映射为 harmonyos，系统版本与设备名走原生模块的信息', () => {
    const info = describeMobileClient({
      os: 'harmony',
      version: '1.0.0',
      harmony: {
        platform: 'harmonyos',
        osVersion: '6.1.0.135 SP57',
        deviceName: 'yro3sc83的擎云 HM740',
        marketName: 'HUAWEI MateBook Pro',
        productModel: 'MNT-W54',
        brand: 'HUAWEI',
      },
    });
    expect(info).toMatchObject({
      platform: 'harmonyos',
      os_version: '6.1.0.135 SP57',
      device_name: 'yro3sc83的擎云 HM740',
      client_type: 'mobile',
      channel: 'appgallery',
    });
  });

  it('鸿蒙取不到原生模块时仍报 harmonyos，设备名不留空', () => {
    const info = describeMobileClient({ os: 'harmony', harmony: null });
    expect(info?.platform).toBe('harmonyos');
    expect(info?.device_name).toBeTruthy();
  });

  it('桌面等无法上报的平台返回 null', () => {
    for (const os of ['web', 'windows', 'macos']) {
      expect(describeMobileClient({ os })).toBeNull();
    }
  });

  it('arch 与 os_version 永远非空：服务端 /endpoints 把这两项当必填', () => {
    const cases = [
      describeMobileClient({ os: 'ios' }),
      describeMobileClient({ os: 'android', android: null }),
      describeMobileClient({ os: 'harmony', harmony: null }),
    ];
    for (const info of cases) {
      expect(info).not.toBeNull();
      expect(info?.arch).toBeTruthy();
      expect(info?.os_version).toBeTruthy();
      expect(info?.device_name).toBeTruthy();
    }
  });

  it('Android 用原生模块给的 ABI 与机型', () => {
    const info = describeMobileClient({
      os: 'android',
      android: {
        arch: 'arm64-v8a',
        deviceName: 'Meizu MEIZU 18',
        osVersion: '13',
      },
    });
    expect(info).toMatchObject({
      platform: 'android',
      arch: 'arm64-v8a',
      device_name: 'Meizu MEIZU 18',
      os_version: '13',
      channel: 'playstore',
    });
  });

  it('runtime_version 与 engine_version 用占位符 -', () => {
    for (const os of ['ios', 'android', 'harmony']) {
      const info = describeMobileClient({ os, harmony: null });
      expect(info?.runtime_version).toBe('-');
      expect(info?.engine_version).toBe('-');
    }
  });

  it('locale 同时给出 BCP 47 与下划线形式', () => {
    const info = describeMobileClient({
      os: 'ios',
      locale: 'zh-Hans',
      timezone: 'Asia/Shanghai',
    });
    expect(info?.locale).toBe('zh-Hans');
    expect(info?.system_locale).toBe('zh_Hans');
    expect(info?.timezone).toBe('Asia/Shanghai');
  });
});

describe('machine_id', () => {
  it('首次生成 UUID 并落盘，之后每次读到的都是同一个', async () => {
    const storage = memoryStore();
    const first = await loadOrCreateMachineId(storage);
    expect(isMachineId(first)).toBe(true);
    expect(storage.dump()[MACHINE_ID_KEY]).toBe(first);

    const second = await loadOrCreateMachineId(storage);
    expect(second).toBe(first);
  });

  it('存储里的值损坏时重新生成，不会把非法值发给服务端', async () => {
    const storage = memoryStore({ [MACHINE_ID_KEY]: 'not-a-uuid' });
    const machineId = await loadOrCreateMachineId(storage);
    expect(isMachineId(machineId)).toBe(true);
    expect(storage.dump()[MACHINE_ID_KEY]).toBe(machineId);
  });

  it('落盘失败也返回本次的 UUID（本次运行仍可上报）', async () => {
    const storage: KeyValueStore = {
      getItem: async () => null,
      setItem: async () => {
        throw new Error('disk full');
      },
      removeItem: async () => undefined,
    };
    const machineId = await loadOrCreateMachineId(storage);
    expect(isMachineId(machineId)).toBe(true);
  });
});
