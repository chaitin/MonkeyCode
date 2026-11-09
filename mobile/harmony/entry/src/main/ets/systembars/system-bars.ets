/**
 * 系统栏（状态栏 / 底部导航栏）的透明化与图标明暗：鸿蒙原生配置。
 *
 * [INPUT]: 依赖 @kit.ArkUI 的 window 模块。
 * [OUTPUT]: systemBarProperties(dark) 与 applySystemBarTheme(win, dark)。
 * [POS]: 纯配置层，不含桥接。EntryAbility（首帧前）与
 *        MonkeySystemBarsTurboModule（主题切换时）都从这里取同一份配置。
 * [PROTOCOL]:
 *   1. setWindowLayoutFullScreen(true) 控制布局，statusBarColor 控制系统栏底色，
 *      两者不是同一个开关。Metro 的鸿蒙 StatusBarDelegate 也会更新底色，
 *      因此 JS 层不能再给 <StatusBar> 传实色背景，否则覆盖这里的透明设置。
 *   2. 设置 statusBarContentColor 之后 isStatusBarLightIcon 立刻失效，
 *      两者不要同时设——只认 contentColor，避免两个开关打架。
 *   3. 手势导航条（TYPE_NAVIGATION_INDICATOR）不能着色，navigationBarColor
 *      只对三键导航栏有效；手势条下面透出的就是页面背景。
 *   4. 主窗口不在全屏/最大化模式（自由窗口、分屏）时该配置不生效，
 *      进入全屏后才生效——不影响手机形态。
 */

import { window } from '@kit.ArkUI';

/** 全透明 ARGB：系统栏不画底色，透出应用页面自己的背景。 */
const TRANSPARENT = '#00000000';

/** 深色页面用的浅色图标（与系统默认值一致，略带透明度更柔和）。 */
const CONTENT_LIGHT = '#E5FFFFFF';

/** 浅色页面用的深色图标。 */
const CONTENT_DARK = '#000000';

/**
 * 按主题拼出系统栏属性。
 *
 * 提取成纯函数是为了让「首帧前」和「主题切换时」用同一份配置：
 * 两处各写一套的话，冷启动和切换后的颜色会不一致。
 */
export function systemBarProperties(darkTheme: boolean): window.SystemBarProperties {
  const contentColor: string = darkTheme ? CONTENT_LIGHT : CONTENT_DARK;
  const properties: window.SystemBarProperties = {
    statusBarColor: TRANSPARENT,
    navigationBarColor: TRANSPARENT,
    statusBarContentColor: contentColor,
    navigationBarContentColor: contentColor,
  };
  return properties;
}

/**
 * 把系统栏设成「透明底 + 跟随主题的图标」。
 *
 * 失败不静默：最终仍会抛给调用方。但有一种失败需要降级 ——
 * 部分设备对三键导航栏属性返回 801（Capability not supported），
 * 此时整次调用都会失败，连状态栏的图标明暗也一起丢掉。
 * 所以补一次只设状态栏的调用，尽量把可见效果留下。
 */
export async function applySystemBarTheme(
  mainWindow: window.Window,
  darkTheme: boolean,
): Promise<void> {
  const contentColor: string = darkTheme ? CONTENT_LIGHT : CONTENT_DARK;
  try {
    await mainWindow.setWindowSystemBarProperties(systemBarProperties(darkTheme));
    return;
  } catch (error) {
    const statusBarOnly: window.SystemBarProperties = {
      statusBarColor: TRANSPARENT,
      statusBarContentColor: contentColor,
    };
    // 第二次失败就直接抛出去：调用方记日志，不再兜第三层。
    await mainWindow.setWindowSystemBarProperties(statusBarOnly);
  }
}
