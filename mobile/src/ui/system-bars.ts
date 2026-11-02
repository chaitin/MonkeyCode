/**
 * [INPUT]: 依赖 Android 侧的 SystemBars 原生模块（见 android/app/.../SystemBarsModule.kt）
 *          与鸿蒙侧的 MonkeySystemBars TurboModule
 *          （见 harmony/entry/src/main/ets/systembars/MonkeySystemBarsTurboModule.ets）。
 * [OUTPUT]: 一个函数 applySystemBarTheme(dark)，把系统栏图标明暗同步给当前平台。
 * [POS]: 深色页与浅色页共用的系统栏适配；iOS 上是空实现。
 * [PROTOCOL]:
 *   1. 只改图标明暗，不改背景色：颜色由 edge-to-edge 的透明系统栏透出页面本身。
 *   2. 安卓与鸿蒙的入口不一样：安卓有原生模块 SystemBars（只设导航栏图标），
 *      鸿蒙走 MonkeySystemBars（状态栏 + 导航栏一起设）。别把两边合到一个判断里，
 *      鸿蒙模块缺了只会静默失效，不会被发现。
 *   3. Metro 将 react-native 指向鸿蒙适配版；其 StatusBarDelegate 会将
 *      backgroundColor 写回窗口，不能传页面实色，否则覆盖原生设置的透明底。
 */

import { NativeModules, Platform, TurboModuleRegistry, type StatusBarProps } from 'react-native';

/** 鸿蒙的状态栏背景单独透明；图标跟随应用主题，其他平台保留原行为。 */
export function systemStatusBarProps(dark: boolean, backgroundColor: string): StatusBarProps {
  return {
    barStyle: dark ? 'light-content' : 'dark-content',
    backgroundColor: isHarmony() ? 'transparent' : backgroundColor,
  };
}

/** 鸿蒙原生模块名；必须与 MonkeySystemBarsTurboModule.NAME 逐字一致。 */
export const HARMONY_SYSTEM_BARS_MODULE = 'MonkeySystemBars';

interface SystemBarsNative {
  setNavigationBarLightIcons?(lightIcons: boolean): void;
}

interface HarmonySystemBarsModule {
  /** true = 深色页面，系统栏用浅色图标。 */
  setDarkTheme(darkTheme: boolean): Promise<void>;
}

function isHarmony(): boolean {
  return String(Platform.OS) === 'harmony';
}

/** 鸿蒙模块；拿不到返回 null。 */
function harmonyModule(): HarmonySystemBarsModule | null {
  try {
    const module = TurboModuleRegistry.get(HARMONY_SYSTEM_BARS_MODULE) as
      | HarmonySystemBarsModule
      | null;
    return module && typeof module.setDarkTheme === 'function' ? module : null;
  } catch {
    return null;
  }
}

/**
 * 把系统栏图标的明暗同步到当前平台。
 *
 * @param dark true = 深色页面，系统栏用浅色图标
 *
 * 原生模块缺失时静默忽略：iOS 没有这套问题，Web 与测试环境也没有这些模块。
 * 这几处都不该因为适配缺失而报错。
 */
export function applySystemBarTheme(dark: boolean): void {
  if (isHarmony()) {
    /*
      鸿蒙侧是异步接口；失败只影响图标明暗，不值得打断渲染。
      同步异常也吞掉：桥接层方法不存在时 RN 会同步抛，不能让它冒到渲染里。
    */
    try {
      const module = harmonyModule();
      if (module) module.setDarkTheme(dark).catch(() => undefined);
    } catch {
      // 忽略：与原生模块缺失同义
    }
    return;
  }
  if (Platform.OS !== 'android') return;
  const module = NativeModules.SystemBars as SystemBarsNative | undefined;
  module?.setNavigationBarLightIcons?.(dark);
}
