/**
 * [INPUT]: 依赖鸿蒙 MonkeyHoldingHand TurboModule 的握姿事件与应用前后台状态。
 * [OUTPUT]: 当前生效的握姿（用于输入卡水平对齐），以及「握姿 → alignItems」映射。
 * [POS]: 握姿跟随的唯一入口；UI 只读这里返回的稳定值，不直接消费原生事件。
 * [PROTOCOL]:
 *   1. 握姿变化必须**稳定 HOLDING_HAND_STABLE_MS 之后**才生效。手指挪动、
 *      换手过程中的瞬态读数会让输入框在左右之间来回跳，比不跟随更烦人。
 *   2. 同一个值的重复事件不能重置计时器，否则持续的握姿事件会让新值永远等不到。
 *   3. 回后台、停用、不支持、订阅失败一律立即居中且不延迟：那时用户看不到界面，
 *      延迟只会让回到前台的第一帧停在错误的一侧。
 */
import { useEffect, useState } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  Platform,
  TurboModuleRegistry,
} from 'react-native';

interface HoldingHandModule {
  start(): void;
  stop(): void;
}

/** 未知/未握持：两者都居中，也是所有降级路径的落点。 */
const UNKNOWN = 16;

/**
 * 握姿必须持续这么久才被采纳。
 *
 * 1s 是实测取舍：0.3s 挡不住换手时的抖动，2s 会让「真的换手了」显得迟钝。
 */
export const HOLDING_HAND_STABLE_MS = 1000;

/** 0=未握持 1=左手 2=右手 3=双手 16=未知；只有明确的单手才偏移。 */
export function holdingHandAlignment(
  hand: number,
): 'flex-start' | 'flex-end' | 'center' {
  return hand === 1 ? 'flex-start' : hand === 2 ? 'flex-end' : 'center';
}

/** 仅宽屏且应用在前台时订阅；不支持或订阅失败时保持居中。 */
export function useHoldingHand(enabled: boolean): number {
  const [hand, setHand] = useState(UNKNOWN);
  useEffect(() => {
    setHand(UNKNOWN);
    if (!enabled || String(Platform.OS) !== 'harmony') return;
    let module: HoldingHandModule | null;
    try {
      module = TurboModuleRegistry.get(
        'MonkeyHoldingHand',
      ) as HoldingHandModule | null;
    } catch {
      return;
    }
    if (!module) return;

    // 已经显示的握姿，以及正在等待稳定的目标值。
    let applied: number = UNKNOWN;
    let pending: number = UNKNOWN;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cancelTimer = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    };

    /**
     * 采纳一次握姿读数，但延迟到它稳定为止。
     *
     * 三种情况分别处理：
     *   - 回到当前已生效的值：撤销待定，不移动（换手取消）。
     *   - 与待定值相同：已经在等它，不重新计时（否则持续事件永远等不到）。
     *   - 新值：重新计满 1s 再 commit。
     */
    const commit = (next: number) => {
      if (next === applied) {
        pending = applied;
        cancelTimer();
        return;
      }
      if (next === pending && timer !== null) return;
      pending = next;
      cancelTimer();
      timer = setTimeout(() => {
        timer = null;
        applied = pending;
        setHand(pending);
      }, HOLDING_HAND_STABLE_MS);
    };

    const subscription = DeviceEventEmitter.addListener(
      'MonkeyHoldingHandChanged',
      (status: number) => commit(status),
    );
    const update = (state: string) => {
      /*
        前后台切换、启停订阅都立即归位：这条路径不经过稳定期，
        否则回到前台的第一帧会停在上一侧的偏移上。
      */
      cancelTimer();
      applied = UNKNOWN;
      pending = UNKNOWN;
      setHand(UNKNOWN);
      try {
        if (state === 'active') module.start();
        else module.stop();
      } catch {
        // 原生模块不可用时不影响聊天。
      }
    };
    const appState = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => {
      cancelTimer();
      subscription.remove();
      appState.remove();
      try {
        module.stop();
      } catch {
        /* 静默降级 */
      }
    };
  }, [enabled]);
  return enabled ? hand : UNKNOWN;
}
