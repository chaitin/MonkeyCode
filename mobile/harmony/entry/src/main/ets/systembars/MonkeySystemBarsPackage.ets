/**
 * 系统栏主题模块的 RNOH Package：把 MonkeySystemBarsTurboModule 注册给 JS。
 *
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 AnyThreadTurboModuleFactory。
 * [OUTPUT]: TurboModule 名 `MonkeySystemBars` 可被 JS 侧取到。
 * [POS]: 鸿蒙侧系统栏适配的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 注册方式与 deviceinfo / keychain 一致：覆写
 *      createAnyThreadTurboModuleFactory 并返回自带工厂的实例。
 *      **不要用 getAnyThreadTurboModuleFactoryByNameMap** —— 那条路径在
 *      RNOH 0.84.4 上实测不生效（hasModule 查不到，报
 *      「Couldn't find Turbo Module on the ArkTs side」）。
 *   2. CPP 侧也要加一条分支（见 cpp/MonkeyNativePackage.h），
 *      只做 ArkTS 侧会报「Have you linked a package that provides this
 *      turbo module on the CPP side?」。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeySystemBarsTurboModule } from './MonkeySystemBarsTurboModule';

/** 工厂：按名字创建模块，只有我们的名字返回实例。 */
class SystemBarsTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeySystemBarsTurboModule.NAME) {
      return new MonkeySystemBarsTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeySystemBarsTurboModule.NAME;
  }
}

export class MonkeySystemBarsPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new SystemBarsTurboModulesFactory(ctx);
  }
}

export default MonkeySystemBarsPackage;
