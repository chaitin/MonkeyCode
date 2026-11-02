/**
 * [INPUT]: 依赖 src/lib/haptics 与 RN 的 NativeModules / Platform / Vibration。
 * [OUTPUT]: 覆盖三档力度、开关、原生模块优先与「震动失败不影响功能」。
 * [POS]: T20 的回归；触觉反馈写错最坏的情况不是不震，而是把正常操作震崩。
 */

const mockVibrate: jest.Mock = jest.fn();
const mockImpact = jest.fn();

let mockNative: { impact: (kind: string) => void } | undefined = {
  impact: mockImpact,
};

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  Vibration: {
    vibrate: (...args: unknown[]) => mockVibrate(...args),
  },
  get NativeModules() {
    return mockNative ? { MonkeyHaptics: mockNative } : {};
  },
}));

import {
  haptic,
  hapticsEnabled,
  resetHapticsForTests,
  setHapticsEnabled,
} from '../src/lib/haptics';

beforeEach(() => {
  mockVibrate.mockClear();
  mockVibrate.mockReset();
  mockImpact.mockClear();
  mockNative = { impact: mockImpact };
  resetHapticsForTests();
});

describe('haptic', () => {
  it('有原生模块时走系统手感常量，不再自己算时长', () => {
    haptic('medium');
    expect(mockImpact).toHaveBeenCalledWith('medium');
    expect(mockVibrate).not.toHaveBeenCalled();
  });

  it('没有原生模块时退回 Vibration', () => {
    mockNative = undefined;
    haptic('light');
    expect(mockVibrate).toHaveBeenCalledWith(10);
    expect(mockImpact).not.toHaveBeenCalled();
  });

  it('警告与错误是两段节奏，不是单次长震', () => {
    mockNative = undefined;
    haptic('warning');
    haptic('error');
    expect(mockVibrate.mock.calls[0][0]).toEqual([0, 16, 60, 16]);
    expect(mockVibrate.mock.calls[1][0]).toEqual([0, 26, 50, 26]);
  });

  it('关掉开关后什么都不做', () => {
    setHapticsEnabled(false);
    expect(hapticsEnabled()).toBe(false);
    haptic('heavy');
    expect(mockImpact).not.toHaveBeenCalled();
    expect(mockVibrate).not.toHaveBeenCalled();
  });

  it('原生与 JS 两条路都抛错时静默吞掉', () => {
    mockNative = {
      impact: () => {
        throw new Error('no haptics');
      },
    };
    expect(() => haptic('light')).not.toThrow();

    mockNative = undefined;
    mockVibrate.mockImplementation(() => {
      throw new Error('no vibrator');
    });
    expect(() => haptic('light')).not.toThrow();
  });
});
