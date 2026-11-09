/**
 * [INPUT]: 依赖 RN 的 Platform 与 theme 里的 dock 尺寸。
 * [OUTPUT]: dockBottomPadding()：胶囊类浮层（底部胶囊、多选操作条）离屏幕底的让位高度。
 * [POS]: dock 与屏幕底之间距离的唯一算法；BottomTabs 与 SelectionBar 共用。
 * [PROTOCOL]:
 *   1. 距离 = 系统导航区 + dock.gap + dock.lift，三者都会被「上移」感知到。
 *   2. 根容器不再预留导航安全区；鸿蒙旧版 total / 2 补偿必须移除。
 *      鸿蒙输入卡片与 dock 共用 floatingBottomGap，安全区只计算一次。
 *   3. 只影响浮层，不改 dockInset（滚动内容底部留白）：内容留白与胶囊高度相关，
 *      与「胶囊离屏幕底多远」无关。
 */

import { Platform } from 'react-native';

import { dock } from './theme';

/** 胶囊与屏幕底之间的基准距离（不含系统导航区）；100% 基准。 */
export const DOCK_BOTTOM_GAP = dock.gap + dock.lift;

/** 浮层可见边界到安全区上沿的距离，跟随主题尺寸缩放。 */
export function floatingBottomGap(sizes: { gap: number; lift: number } = dock): number {
  return sizes.gap + sizes.lift;
}

/**
 * 胶囊离屏幕底的距离。
 *
 * @param bottomInset 当前机器的系统导航区高度（`useSafeAreaInsets().bottom`）
 * @param os 平台名；默认取当前平台，测试可显式传入
 * @param sizes 当前主题的胶囊尺寸；默认取 100% 基准。随显示比例缩放时必须传 `theme.dock`
 */
export function dockBottomPadding(
  bottomInset: number,
  _os: string = String(Platform.OS),
  sizes: { gap: number; lift: number } = dock,
): number {
  return bottomInset + floatingBottomGap(sizes);
}
