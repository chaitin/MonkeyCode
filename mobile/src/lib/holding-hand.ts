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

export function holdingHandAlignment(
  hand: number,
): 'flex-start' | 'flex-end' | 'center' {
  return hand === 1 ? 'flex-start' : hand === 2 ? 'flex-end' : 'center';
}

/** 仅宽屏且应用在前台时订阅；不支持或订阅失败时保持居中。 */
export function useHoldingHand(enabled: boolean): number {
  const [hand, setHand] = useState(16);
  useEffect(() => {
    setHand(16);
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
    const subscription = DeviceEventEmitter.addListener(
      'MonkeyHoldingHandChanged',
      (status: number) => setHand(status),
    );
    const update = (state: string) => {
      setHand(16);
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
      subscription.remove();
      appState.remove();
      try {
        module.stop();
      } catch {
        /* 静默降级 */
      }
    };
  }, [enabled]);
  return enabled ? hand : 16;
}
