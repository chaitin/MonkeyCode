/**
 * [INPUT]: 依赖 RN 的 Keyboard 事件与 Platform。
 * [OUTPUT]: 一个 hook，返回键盘当前占用的高度（0 表示收起）。
 * [POS]: 全应用唯一的键盘高度来源；App 根容器按它让出底部空间。
 * [PROTOCOL]: 见 docs/UI-REFACTOR-PLAN.md 的键盘一节。
 */

import { useContext, useEffect, useState, createContext } from 'react';
import {
  Dimensions,
  Keyboard,
  Platform,
  type KeyboardEvent,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

/**
 * 键盘占用的高度。
 *
 * 为什么必须自己做：
 * 本工程开了 edge-to-edge（`edgeToEdgeEnabled=true`），Android 15+ 起系统强制
 * 全屏绘制，`windowSoftInputMode="adjustResize"` 不再让窗口收缩——键盘只会通过
 * IME insets 暴露出来。不消费它，输入框就会被键盘整块盖住（真机实测：
 * 点输入框键盘弹起，输入框仍在屏幕原位，一个字都看不见）。
 *
 * 事件选择：
 * - iOS 用 `keyboardWillShow`：能和键盘动画同步，避免先看到一帧被遮住的布局。
 * - Android 只有 `keyboardDidShow` 可靠：部分机型不发 will 事件，
 *   而 did 事件的高度已经是最终值。
 *
 * 返回值是「从屏幕底到键盘顶」的整段距离，含系统导航栏。
 * 调用方直接用即可，不要再减安全区。
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (event: KeyboardEvent): void => {
      setHeight(coveredHeight(event.endCoordinates));
    };
    const onHide = (): void => setHeight(0);

    const show = Keyboard.addListener(showEvent, onShow);
    const hide = Keyboard.addListener(hideEvent, onHide);
    // 热重载或切换页面后事件可能漏接：挂载时同步一次当前值
    const metrics = Keyboard.metrics?.();
    if (metrics) setHeight(coveredHeight(metrics));

    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return height;
}

/**
 * 键盘实际遮住了屏幕多高。
 *
 * 不能只用 `height`：三键导航的机器上它只报键盘条自身的高度，不含导航栏，
 * 于是按它让位会差一截——输入框下半部连着工具条一起被压在键盘下面
 * （真机实测截图：输入框可见，工具条整条不见了）。
 *
 * `screenY` 是键盘顶边在屏幕上的 y 坐标，用「屏幕高 - screenY」得到的才是
 * 从屏幕底到键盘顶的整段距离，天然含导航栏。两种口径取较大值，
 * 这样无论哪一侧报得更全，都不会少让。
 *
 * 外接键盘/悬浮键盘可能报 height 为 0 且 screenY 贴底，结果仍是 0，按收起处理。
 */
export function coveredHeight(
  coordinates: { height?: number; screenY?: number } | undefined,
): number {
  if (!coordinates) return 0;
  const own = Math.max(0, Math.round(coordinates.height ?? 0));
  const screenY = coordinates.screenY;
  if (typeof screenY !== 'number' || !Number.isFinite(screenY) || screenY <= 0) {
    return own;
  }
  const fromBottom = Math.max(
    0,
    Math.round(Dimensions.get('screen').height - screenY),
  );
  return Math.max(own, fromBottom);
}

/**
 * 页面实际要让出的高度。
 *
 * 直接把键盘高度整段让出来，**不要**减安全区：
 * Android 的 `keyboardDidShow.height` 是键盘自身的高度，不含系统导航栏
 * （实测：手势导航下减掉 insets.bottom 会让底部工具条被键盘压住一行）。
 * 多留一条导航栏的空白只是视觉上的间隙，少留一条就是一个不可用的按钮。
 *
 * 刻意不提供「减安全区」的选项：`useKeyboardHeight` 返回的已经是含导航栏的
 * 整段距离，再减就成了负数或漏让，而这类错误在真机上表现为「工具条整条消失」，
 * 很难从代码看出来。
 */
export function keyboardInset(keyboardHeight: number): number {
  return keyboardHeight > 0 ? keyboardHeight : 0;
}

/**
 * 机器底部导航栏的真实高度（手势条或三键导航）。
 *
 * 用 context 而不是 useSafeAreaInsets：后者在 Provider 之外会抛错，
 * 而这些底部弹层在测试里可能被直接渲染。取不到就返回 0。
 *
 * 三键导航的机器上这个值约 48dp，手势导航约 16–24dp；
 * 凡是贴在屏幕底部的固定元素都必须让出它，否则会与系统键重叠。
 */
export function useBottomInset(): number {
  const insets = useContext(SafeAreaInsetsContext);
  return insets?.bottom ?? 0;
}

/**
 * 键盘让位由谁负责。
 *
 * `root`：页面根按键盘高度整体让位，贴底元素在键盘收起时补回导航区。
 * `native`：Android 原生页面容器按 IME 动画让位，并且已经减去页面恒定让出的
 * 导航区；此时 JS 不能再按键盘事件切换底部安全区，否则动画结束后会多跳一格。
 */
export type ImeOwner = 'root' | 'native';
const ImeOwnerContext = createContext<ImeOwner>('root');
export const ImeOwnerProvider = ImeOwnerContext.Provider;

/**
 * 贴底控件 / 滚动内容要额外让出的系统导航区。
 *
 * 根容器只让键盘，不再统一让导航栏——否则页面底部会留出一条与内容断开、
 * 只涂页面底色的色带，看起来像多了一条不透明的导航栏（内容不能滚到它下面）。
 * 现在内容一直铺到屏幕底（导航栏本身透明），由每个贴底元素自己让出这一截。
 *
 * 根容器负责键盘让位的页面，键盘弹起时这一截已被键盘盖住，必须归零，
 * 否则输入框与键盘之间会多出一条空白；键盘收起时再补回来，就出现了
 * 「动画结束再跳一下」。原生页面容器自己处理 IME 时，导航区恒定保留，
 * 容器只补剩下的键盘高度，两端对齐，全程不需要切换。
 */
export function useBottomBarInset(): number {
  const insets = useContext(SafeAreaInsetsContext);
  const owner = useContext(ImeOwnerContext);
  const keyboard = useKeyboardHeight();
  const bottom = insets?.bottom ?? 0;
  if (owner === 'native') return bottom;
  return keyboard > 0 ? 0 : bottom;
}
