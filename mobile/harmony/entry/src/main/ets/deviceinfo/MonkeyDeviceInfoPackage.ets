/**
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 TurboModulesFactory。
 * [OUTPUT]: 把 MonkeyDeviceInfo 这个 TurboModule 注册进 RNOH。
 * [POS]: 鸿蒙侧设备信息模块的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 名称必须与 JS 侧 TurboModuleRegistry.get('MonkeyDeviceInfo') 逐字一致，
 *      写错不会编译失败，运行时只会拿到 undefined。
 *   2. 注册方式与 @react-native-ohos/async-storage 一致：覆写
 *      createAnyThreadTurboModuleFactory 并返回自带工厂的实例。
 *      **不要用 getAnyThreadTurboModuleFactoryByNameMap** —— 那个方法在
 *      RNOH 0.84.4 上虽然标着「当前 API」，但 RNInstance 走的是
 *      createAnyThreadTurboModuleFactory 分支，用它会注册不上，
 *      表现为「Couldn't find Turbo Module on the ArkTs side」。
 *   3. 还需要 CPP 侧的 Package（见 cpp/MonkeyNativePackage.h）。只做 ArkTS 侧
 *      时 hasModule 能返回 true，但 TurboModuleFactory 找不到 C++ 侧的创建者。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyDeviceInfoTurboModule } from './MonkeyDeviceInfoTurboModule';

class DeviceInfoTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyDeviceInfoTurboModule.NAME) {
      return new MonkeyDeviceInfoTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyDeviceInfoTurboModule.NAME;
  }
}

export class MonkeyDeviceInfoPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new DeviceInfoTurboModulesFactory(ctx);
  }
}

export default MonkeyDeviceInfoPackage;
