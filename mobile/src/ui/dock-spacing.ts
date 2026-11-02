/**
 * [INPUT]: 依赖 RN 的 Platform 与 theme 里的 dock 尺寸。
 * [OUTPUT]: dockBottomPadding()：胶囊类浮层（底部胶囊、多选操作条）离屏幕底的让位高度。
 * [POS]: dock 与屏幕底之间距离的唯一算法；BottomTabs 与 SelectionBar 共用。
 * [PROTOCOL]:
 *   1. 距离 = 系统导航区 + dock.gap + dock.lift，三者都会被「上移」感知到。
 *   2. **鸿蒙取一半**：鸿蒙的自绘胶囊放在已经让出 SafeArea 的根容器里，
 *      再叠加一次 insets.bottom 等于让了两次——真机实测胶囊离屏幕底 53vp，
 *      安卓同款布局只有 22vp（差距正好是一份 insets.bottom）。
 *      整体除以 2 后鸿蒙是 26.5vp，与安卓的观感对齐；不要只减 insets.bottom，
 *      那样手势条尺寸一变又会回到偏高的位置。
 *   3. 只影响浮层，不改 dockInset（滚动内容底部留白）：内容留白与胶囊高度相关，
 *      与「胶囊离屏幕底多远」无关。
 */

import { Platform } from 'react-native';

import { dock } from './theme';

/** 胶囊与屏幕底之间的基准距离（不含系统导航区）；100% 基准。 */
export const DOCK_BOTTOM_GAP = dock.gap + dock.lift;

/**
 * 胶囊离屏幕底的距离。
 *
 * @param bottomInset 当前机器的系统导航区高度（`useSafeAreaInsets().bottom`）
 * @param os 平台名；默认取当前平台，测试可显式传入
 * @param sizes 当前主题的胶囊尺寸；默认取 100% 基准。随显示比例缩放时必须传 `theme.dock`
 */
export function dockBottomPadding(
  bottomInset: number,
  os: string = String(Platform.OS),
  sizes: { gap: number; lift: number } = dock,
): number {
  const total = bottomInset + sizes.gap + sizes.lift;
  return os === 'harmony' ? total / 2 : total;
}
