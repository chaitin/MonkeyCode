/**
 * [INPUT]: 依赖 RN 的 Clipboard（iOS / Android）与鸿蒙原生模块 MonkeyClipboard。
 * [OUTPUT]: 三端统一的 copyText / readClipboard，失败时明确报错。
 * [POS]: 剪贴板的唯一入口；页面不再直接 import RN 的 Clipboard。
 * [PROTOCOL]:
 *   1. **鸿蒙必须走原生模块**：RNOH 没有实现 RN 的 Clipboard TurboModule，
 *      `Clipboard.setString()` 在鸿蒙上既不报错也不生效——调用成功、
 *      界面弹出「已复制」，粘贴出来却是空的。这类静默失败比报错更糟。
 *   2. copyText 返回 void，但内部会 await 原生写入；失败抛错让调用方决定文案。
 *      不要吞掉错误：吞掉就等于把「没复制成功」显示成「已复制」。
 *   3. iOS / Android 继续用 RN 的实现（已由系统保证），不在原生侧重复造。
 */

import { Clipboard, Platform, TurboModuleRegistry } from 'react-native';

import { createLogger } from './log';

const log = createLogger('clipboard');

/** 原生模块名；与 ArkTS 侧 MonkeyClipboardTurboModule.NAME 逐字一致。 */
export const HARMONY_CLIPBOARD_MODULE = 'MonkeyClipboard';

interface HarmonyClipboardModule {
  setString(text: string): void;
  getString(): Promise<string>;
}

/** Platform.OS 的类型里没有 'harmony'，取成字符串再比较。 */
function isHarmony(): boolean {
  return String(Platform.OS) === 'harmony';
}

function harmonyClipboard(): HarmonyClipboardModule | null {
  if (!isHarmony()) return null;
  try {
    const module = TurboModuleRegistry.get(HARMONY_CLIPBOARD_MODULE) as
      | HarmonyClipboardModule
      | null;
    return module && typeof module.setString === 'function' ? module : null;
  } catch (error) {
    log.warn('取鸿蒙剪贴板模块失败', { error: String(error) });
    return null;
  }
}

/**
 * 写入剪贴板。
 *
 * 失败抛错而不是静默返回：调用方据此决定是弹「已复制」还是「复制失败」。
 * 鸿蒙没有原生模块时直接抛，避免出现「提示成功但没写进去」。
 */
export function copyText(text: string): void {
  const harmony = harmonyClipboard();
  if (isHarmony()) {
    if (!harmony) {
      throw new Error('clipboard_unavailable');
    }
    harmony.setString(text);
    return;
  }
  /*
    RN 的 Clipboard.setString 在 iOS / Android 上是同步 API，
    但内部派发给原生模块；没有返回值可等。这里保持原样。
  */
  Clipboard.setString(text);
}

/** 读回剪贴板；鸿蒙走原生模块，其余走 RN。失败返回空串。 */
export async function readClipboard(): Promise<string> {
  try {
    const harmony = harmonyClipboard();
    if (isHarmony()) {
      return harmony ? await harmony.getString() : '';
    }
    return await Clipboard.getString();
  } catch (error) {
    log.warn('读取剪贴板失败', { error: String(error) });
    return '';
  }
}
