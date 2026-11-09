/** Share gesture ownership with main pages hosted in independent React roots. */
import React, {
  createContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { Platform } from 'react-native';
import type { PanGesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

/**
 * 鸿蒙端不支持拖拽开合侧栏。
 *
 * 两个原因，都是实测出来的：
 * 1. RNGH 的鸿蒙包把手势状态按顶层事件派发（`onGestureHandlerStateChange`），
 *    而 RN 0.84 新架构不再转发 `UIManager.genericDirectEventTypes`，每次手势
 *    都会抛 `Unsupported top level event type`，状态机走不完。
 * 2. 为了让代码块 / 表格的水平滚动不被侧栏拖拽抢走，每个这样的节点上都挂了
 *    一个 `Gesture.Native().disallowInterruption(true)`。一个长对话就是几十个
 *    原生手势节点，在拖拽不可用时纯属白烧。
 *
 * 打开与关闭改走点击：标题栏的菜单按钮 + 点击遮罩，这条路径不碰 RNGH。
 * 其他平台保持可拖拽，行为不变。
 *
 * 写成函数而不是模块级常量：每次读一次 `Platform.OS` 的成本可以忽略，
 * 但常量会让「按平台分叉」这件事在测试里无法覆盖——测试改完 Platform 再
 * 渲染，读到的还是 import 那一刻的值。
 */
export function drawerDragSupported(): boolean {
  return (Platform.OS as string) !== 'harmony';
}

type DrawerGestureScope = {
  pan: PanGesture;
  touchOwner: SharedValue<number>;
};
export const DrawerPanContext = createContext<DrawerGestureScope | null>(null);
let current: DrawerGestureScope | null = null;
const listeners = new Set<() => void>();
const snapshot = () => current;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(scope: DrawerGestureScope | null) {
  current = scope;
  listeners.forEach(listener => listener());
}

export function useDrawerGestureSource(
  pan: PanGesture,
  touchOwner: SharedValue<number>,
) {
  const supported = drawerDragSupported();
  const scope = useMemo(
    () => (supported ? { pan, touchOwner } : null),
    [supported, pan, touchOwner],
  );
  useLayoutEffect(() => {
    if (!scope) return;
    publish(scope);
    return () => {
      if (current === scope) publish(null);
    };
  }, [scope]);
  return scope;
}

/** Context does not cross NativePage React roots; modal sheets stay independent. */
export function NativeDrawerGestureScope({
  children,
  enabled,
}: {
  children: React.ReactNode;
  enabled: boolean;
}) {
  const scope = useSyncExternalStore(subscribe, snapshot);
  return (
    <DrawerPanContext.Provider
      value={enabled && scope?.pan.config.enabled ? scope : null}
    >
      {children}
    </DrawerPanContext.Provider>
  );
}
