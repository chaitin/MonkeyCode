/**
 * 系统栏主题的 TurboModule：把「图标明暗跟随应用主题」暴露给 JS。
 *
 * [INPUT]: 依赖 RNOH 的 AnyThreadTurboModule 与同目录 system-bars.ets。
 * [OUTPUT]: TurboModule `MonkeySystemBars`，方法 setDarkTheme(dark)。
 * [POS]: 鸿蒙端系统栏的桥接层；由 src/ui/system-bars.ts 在主题变化时调用。
 * [PROTOCOL]:
 *   1. 具体配置（透明底色、图标色值）都在 system-bars.ets，
 *      这里只负责「拿到主窗口 + 转发」。不要在这里再写一套色值。
 *   2. 接口名、方法名必须与 JS 侧 src/ui/system-bars.ts 的常量逐字一致，
 *      写错不会编译失败，运行时只会拿到 undefined。
 *   3. CPP 侧也要有对应分支（cpp/MonkeyNativePackage.h 的 methodMap_），
 *      只做 ArkTS 侧会报「Have you linked a package that provides this
 *      turbo module on the CPP side?」。
 */

import { window } from '@kit.ArkUI';
import { AnyThreadTurboModule, AnyThreadTurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import { applySystemBarTheme } from './system-bars';

export class MonkeySystemBarsTurboModule extends AnyThreadTurboModule {
  public static readonly NAME = 'MonkeySystemBars';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /**
   * 切换系统栏图标的明暗。
   *
   * @param darkTheme true = 深色页面，用浅色图标；false = 浅色页面，用深色图标。
   */
  async setDarkTheme(darkTheme: boolean): Promise<void> {
    const mainWindow: window.Window = this.ctx.uiAbilityContext.windowStage.getMainWindowSync();
    await applySystemBarTheme(mainWindow, darkTheme);
  }
}
