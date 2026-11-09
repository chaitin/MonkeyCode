/**
 * [INPUT]: 依赖 src/lib/holding-hand 的握姿订阅与对齐映射。
 * [OUTPUT]: 覆盖状态映射、稳定期（1s 才生效）、抖动撤销、前后台立即归位与窄屏不订阅。
 * [POS]: 握姿跟随的行为回归；不渲染输入卡，只观察 hook 返回值。
 * [PROTOCOL]: 稳定期用假计时器推进，断言「未到点不生效 / 到点生效」两侧。
 */
import React from 'react';
import { act, create } from 'react-test-renderer';
import {
  AppState,
  DeviceEventEmitter,
  Platform,
  TurboModuleRegistry,
} from 'react-native';
import {
  HOLDING_HAND_STABLE_MS,
  holdingHandAlignment,
  useHoldingHand,
} from '../src/lib/holding-hand';

function mountProbe() {
  const seen = { hand: 16 };
  function Probe({ enabled }: { enabled: boolean }) {
    seen.hand = useHoldingHand(enabled);
    return null;
  }
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(<Probe enabled />);
  });
  return { seen, root, Probe };
}

function setup() {
  jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
  const module = { start: jest.fn(), stop: jest.fn() };
  jest.spyOn(TurboModuleRegistry, 'get').mockReturnValue(module as never);
  let stateChanged: (state: import('react-native').AppStateStatus) => void =
    () => {};
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, listener) => {
    stateChanged = listener;
    return { remove: jest.fn() } as never;
  });
  return {
    module,
    setState: (state: import('react-native').AppStateStatus) =>
      stateChanged(state),
  };
}

/** 推进稳定期，并把 setState 收进 act。 */
function wait(ms: number) {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

describe('握姿输入框', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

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

  test('握姿稳定满 1s 才生效，不足 1s 不动', () => {
    const { setState } = setup();
    const { seen } = mountProbe();
    act(() => setState('active'));

    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    expect(seen.hand).toBe(16);

    wait(HOLDING_HAND_STABLE_MS - 1);
    expect(seen.hand).toBe(16);

    wait(1);
    expect(seen.hand).toBe(1);
  });

  test('1s 内换手：只采纳最后稳定下来的那一侧', () => {
    const { setState } = setup();
    const { seen } = mountProbe();
    act(() => setState('active'));

    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    wait(600);
    // 换手：重新计满 1s
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 2));
    wait(600);
    expect(seen.hand).toBe(16);
    wait(400);
    expect(seen.hand).toBe(2);
  });

  test('1s 内回到原来的握姿：撤销待定，不移动', () => {
    const { setState } = setup();
    const { seen } = mountProbe();
    act(() => setState('active'));

    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(1);

    // 短暂误判成右手，又在稳定期内回到左手
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 2));
    wait(500);
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(1);
  });

  test('持续收到同一个值不会把生效时间一直往后推', () => {
    const { setState } = setup();
    const { seen } = mountProbe();
    act(() => setState('active'));

    // 原生事件可能是持续性的：每 200ms 报一次同样的 1
    for (let i = 0; i < 4; i += 1) {
      act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
      wait(200);
    }
    // 累计 800ms，仍未生效
    expect(seen.hand).toBe(16);
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    wait(200);
    // 首次读数的 1s 到点，必须已经生效
    expect(seen.hand).toBe(1);
  });

  test('切后台立即归位居中，不等稳定期；回前台重新订阅', () => {
    const { module, setState } = setup();
    const { seen } = mountProbe();
    act(() => setState('active'));

    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 2));
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(2);

    // 切后台：立刻归位，不走稳定期
    act(() => setState('background'));
    expect(seen.hand).toBe(16);
    expect(module.stop).toHaveBeenCalled();

    // 回前台重新订阅，但握姿仍需重新稳定
    act(() => setState('active'));
    expect(module.start).toHaveBeenCalled();
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    expect(seen.hand).toBe(16);
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(1);
  });

  test('停用后归位居中，且不再响应握姿事件', () => {
    const { module } = setup();
    const { seen, root, Probe } = mountProbe();
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 2));
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(2);

    act(() => {
      root.update(<Probe enabled={false} />);
    });
    expect(seen.hand).toBe(16);
    act(() => DeviceEventEmitter.emit('MonkeyHoldingHandChanged', 1));
    wait(HOLDING_HAND_STABLE_MS);
    expect(seen.hand).toBe(16);
    expect(module.stop).toHaveBeenCalled();
  });
});
