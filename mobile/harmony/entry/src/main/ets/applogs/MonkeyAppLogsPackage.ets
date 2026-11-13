/**
 * 鸿蒙侧 MonkeyAppLogs 的注册点。
 *
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 TurboModulesFactory。
 * [OUTPUT]: 把 MonkeyAppLogs TurboModule 注册进 RNOH。
 * [POS]: 由 PackageProvider 挂进原生包清单；ArkTS 与 CPP 两侧必须同时注册。
 * [PROTOCOL]:
 *   1. 名称必须与 MonkeyAppLogsTurboModule.NAME 逐字一致。
 *   2. 用 createAnyThreadTurboModuleFactory（与 deviceinfo 一致）；
 *      getAnyThreadTurboModuleFactoryByNameMap 在 0.84.4 上注册不上。
 *   3. CPP 侧见 cpp/MonkeyNativePackage.h 的 MonkeyAppLogsTurboModule。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyAppLogsTurboModule } from './MonkeyAppLogsTurboModule';

class AppLogsTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyAppLogsTurboModule.NAME) {
      return new MonkeyAppLogsTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyAppLogsTurboModule.NAME;
  }
}

export class MonkeyAppLogsPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new AppLogsTurboModulesFactory(ctx);
  }
}

export default MonkeyAppLogsPackage;
