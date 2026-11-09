/**
 * [INPUT]: 无运行时依赖，仅 React context。
 * [OUTPUT]: useReportSheetHeight()：弹层内容向所在面板上报「自然高度」的入口。
 * [POS]: 弹层面板与弹层内容之间的唯一连接；解耦「谁量高度」和「谁用高度」。
 * [PROTOCOL]:
 *   1. 只有自建原生页面容器（Android 试点 / 鸿蒙 Navigation）里的弹层需要它。
 *      native-stack 的 formSheet 使用 fitToContents，内容不需要向自建宿主上报。
 *   2. 内容必须在拿到「头部高度 + 列表内容高度」时再调用，单侧为 0 时不要报，
 *      否则面板会先按半个高度长出来再跳一下。
 *   3. 不在面板内调用是安全的：没有 Provider 时它就是空操作。
 */

import { createContext, useContext } from 'react';

/** 上报自然高度；没有 Provider 时为空操作。 */
export const SheetHeightContext = createContext<
  ((height: number) => void) | null
>(null);

export function useReportSheetHeight(): (height: number) => void {
  const report = useContext(SheetHeightContext);
  return report ?? noop;
}

function noop(): void {}
