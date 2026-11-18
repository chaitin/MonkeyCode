/**
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 AnyThreadTurboModuleFactory。
 * [OUTPUT]: 把 MonkeyTls 这个 TurboModule 注册进 RNOH。
 * [POS]: 鸿蒙侧 TLS 模块的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 注册方式与 deviceinfo 一致：覆写 createAnyThreadTurboModuleFactory。
 *      **不要用 getAnyThreadTurboModuleFactoryByNameMap**，RNOH 0.84.4 的
 *      RNInstance 走 createAnyThreadTurboModuleFactory 分支，用那个注册不上。
 *   2. 还需要 CPP 侧的 Package（见 cpp/MonkeyNativePackage.h），只做 ArkTS 侧
 *      时 hasModule 能返回 true，但 TurboModuleFactory 找不到创建者。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyTlsTurboModule } from './MonkeyTlsTurboModule';

class TlsTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyTlsTurboModule.NAME) {
      return new MonkeyTlsTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyTlsTurboModule.NAME;
  }
}

export class MonkeyTlsPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new TlsTurboModulesFactory(ctx);
  }
}

export default MonkeyTlsPackage;
