import React from 'react';
import { act, create } from 'react-test-renderer';
import {
  AppState,
  DeviceEventEmitter,
  Platform,
  TurboModuleRegistry,
} from 'react-native';
import { holdingHandAlignment, useHoldingHand } from '../src/lib/holding-hand';

describe('握姿输入框', () => {
  afterEach(() => jest.restoreAllMocks());

  test.each([
    [1, 'flex-start'],
    [2, 'flex-end'],
    [0, 'center'],
    [3, 'center'],
    [16, 'center'],
    [99, 'center'],
  ])('状态 %s 对齐为 %s', (hand, alignment) => {
    expect(holdingHandAlignment(hand as number)).toBe(alignment);
  });

  test('宽屏订阅、握姿更新、后台停止及窄屏清理', () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    const module = { start: jest.fn(), stop: jest.fn() };
    jest.spyOn(TurboModuleRegistry, 'get').mockReturnValue(module as never);
    let stateChanged: (state: import('react-native').AppStateStatus) => void = () => {};
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, listener) => {
        stateChanged = listener;
        return { remove: jest.fn() };
      });
    let hand = 16;
    function Probe({ enabled }: { enabled: boolean }) {
      hand = useHoldingHand(enabled);
      return null;
    }
    let root: ReturnType<typeof create>;
    act(() => {
      root = create(<Probe enabled />);
    });
    act(() => {
      stateChanged('active');
    });
    expect(module.start).toHaveBeenCalled();
    act(() => {
      DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1);
    });
    expect(hand).toBe(1);
    act(() => {
      stateChanged('background');
    });
    expect(hand).toBe(16);
    expect(module.stop).toHaveBeenCalled();
    act(() => {
      root.update(<Probe enabled={false} />);
    });
    act(() => {
      DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 2);
    });
    expect(hand).toBe(16);
    act(() => {
      root.unmount();
    });
  });
});
