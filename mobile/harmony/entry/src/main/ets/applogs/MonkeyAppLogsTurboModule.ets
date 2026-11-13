/**
 * 鸿蒙侧 MonkeyAppLogs TurboModule。
 *
 * [INPUT]: 依赖 applogs/AppLogs 的单例与 RNOH 的 AnyThreadTurboModule。
 * [OUTPUT]: 向 JS 暴露 launchId / currentFile / append / list / share。
 * [POS]: JS src/log/native.ts 在鸿蒙上的唯一入口。
 * [PROTOCOL]:
 *   1. 方法名、参数个数必须与 CPP 侧 MonkeyNativePackage.h 的 methodMap_ 逐字一致。
 *   2. append / currentFile / launchId 是同步方法（JS 侧 append 走阻塞调用），
 *      在 CPP 侧要用 ARK_METHOD_METADATA；list / share 返回 Promise，用 ARK_ASYNC_METHOD_METADATA。
 *   3. 日志写入永远不抛错：append 内部已兜住，这里再包一层也不必要。
 */

import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';
import { appLogs, AppLogEntry } from './AppLogs';

export class MonkeyAppLogsTurboModule extends AnyThreadTurboModule {
  public static readonly NAME: string = 'MonkeyAppLogs';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
    /*
      初始化放在这里而不是 EntryAbility：本模块跑在 RN worker 的 ArkTS 上下文，
      与 UIAbility 主线程的模块单例不共享。所有写入都归 worker，
      主线程只在 onDestroy 里删哨兵文件。
    */
    try {
      appLogs.attach(ctx.uiAbilityContext);
    } catch (error) {
      // 初始化失败时各方法会退化成空实现，不影响业务
    }
  }

  launchId(): string {
    return appLogs.getLaunchId();
  }

  currentFile(): string {
    return appLogs.currentFile();
  }

  append(line: string): boolean {
    return appLogs.append(line);
  }

  async list(): Promise<AppLogEntry[]> {
    return appLogs.list();
  }

  async share(name: string): Promise<void> {
    await appLogs.share(name, this.ctx.uiAbilityContext);
  }
}
