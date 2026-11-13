/**
 * 鸿蒙侧 EntryAbility。
 *
 * [INPUT]: 依赖 RNOH 的 RNAbility / RNOHCoreContext，ArkUI 的 AppStorage 与 window，
 *          以及 systembars/system-bars.ets 的配置函数。
 * [OUTPUT]: 页面入口 + 系统返回键转交 JS + 首帧前的透明系统栏。
 * [POS]: 鸿蒙应用生命周期的入口；返回键与系统栏的桥接点。
 * [PROTOCOL]:
 *   1. RNAbility **没有**覆写 UIAbility 的 `onBackPressed`。不覆写时系统按默认行为
 *      直接把 UIAbility 移到后台或销毁——表现就是「任何页面按返回都被踢出去」，
 *      JS 侧的 BackHandler、「多选优先退出」「二级返回上一级」一次都不会触发。
 *   2. 正确做法是覆写 `onBackPressed()`，把事件交给 RNOH，由它转成 JS 的
 *      `hardwareBackPress` 事件；BackHandler 依次询问订阅者，
 *      没人处理时才 `exitApp()`。
 *   3. 拿 core context 的方式是 AppStorage：RNAbility 在 onCreate 里
 *      `AppStorage.setOrCreate('RNOHCoreContext', ...)`，Index.ets 用
 *      `@StorageLink('RNOHCoreContext')` 取的也是同一个。
 *      RNInstancesCoordinator 是 private，没有别的入口。
 *   4. 返回 true 的语义（UIAbility 文档）：移到后台不销毁，false 才是销毁。
 *      恒 true 才能让 JS 的「再按一次退出」有第二次按键的机会；
 *      恒 false 就变成「一按就退」，二次确认失效。
 *
 * Copyright (c) 2025 Huawei Technologies Co., Ltd.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { RNOHCoreContext } from '@rnoh/react-native-openharmony';
import { RNAbility } from '@rnoh/react-native-openharmony';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';

import { markCleanExit } from '../applogs/AppLogs';
import { applySystemBarTheme } from '../systembars/system-bars';

const DOMAIN = 0x0000;

export default class EntryAbility extends RNAbility {
  override getPagePath() {
    return 'pages/Index';
  }

  override getRNOHWorkerScriptUrl() {
    return 'entry/ets/workers/RNOHWorker.ets';
  }

  /**
   * 正常销毁：删掉崩溃哨兵。
   *
   * 运行日志的初始化与写入都在 RN worker 里（见 applogs/AppLogs.ets 的文件头），
   * 这里不碰模块单例——主线程与 worker 是两个 ArkTS 上下文。
   * 文件系统是两者唯一的共享介质，删哨兵这一步只需要路径。
   */
  override onDestroy(): void {
    markCleanExit(this.context);
    super.onDestroy();
  }

  /**
   * 首帧之前把系统栏定下来。
   *
   * 保留父类的 setWindowLayoutFullScreen(true)，使页面可布局到系统栏下方。
   *
   * 之后把状态栏 / 三键导航栏的底色显式写成全透明。
   * 图标先按「深色页面」定（浅色图标）而不是系统深浅色：应用的第一帧
   * 加载偏好前的根容器是 #0a0a0a 深底（见 App.tsx 的 styles.boot），
   * 用系统色的话浅色系统上会闪一瞬黑图标压在深底上。
   * 应用主题是应用内设置，可以跟系统不一致，所以 JS 挂载后
   * 由 src/ui/system-bars.ts 立刻用真实主题覆盖这一次。
   *
   * 注意：后续 <StatusBar> 仍会写窗口属性，其 backgroundColor 也必须透明。
   * 系统栏配色失败只记日志，不影响应用内容加载。
   */
  protected override async onWindowSetup(mainWindow: window.Window): Promise<void> {
    await super.onWindowSetup(mainWindow);
    try {
      await applySystemBarTheme(mainWindow, true);
    } catch (error) {
      hilog.warn(DOMAIN, 'MonkeyAI', 'Failed to set system bar properties: %{public}s',
        JSON.stringify(error));
    }
  }

  /**
   * 系统返回键（侧滑返回 / 三键导航的返回）。
   *
   * 转给 RNOHCoreContext.dispatchBackPress()：它会对每个 RNInstance 调
   * onBackPress → emitDeviceEvent('hardwareBackPress')，JS 侧的 BackHandler
   * 收到后按订阅顺序询问，全都不处理才 exitApp()。
   *
   * 不要自己 emitDeviceEvent：那样拿不到 RNInstance，也绕过了多实例分发。
   *
   * 返回值语义（见 UIAbility.onBackPressed 文档）：
   * true = 移到后台不销毁，false = 销毁 UIAbility。
   * 恒 true 才能让 JS 的「再按一次退出」有第二次按键的机会。
   */
  override onBackPressed(): boolean {
    const context = AppStorage.get<RNOHCoreContext>('RNOHCoreContext');
    context?.dispatchBackPress();
    return true;
  }
}
