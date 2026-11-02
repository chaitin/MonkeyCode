/**
 * 关键资产存储的 RNOH Package：把 MonkeyKeychainTurboModule 注册给 JS。
 *
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 TurboModulesFactory。
 * [OUTPUT]: TurboModule 名 `MonkeyKeychain` 可被 JS 侧取到。
 * [POS]: 鸿蒙侧凭据存储的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]: 名称必须与 JS 侧 src/native/keychain.ts 里的常量逐字一致，
 *             写错不会编译失败，运行时只会拿到 undefined。
 *             注册方式与 @react-native-ohos/async-storage 完全一致：
 *             覆写 createAnyThreadTurboModuleFactory 并返回自带工厂的实例。
 *             不用 getAnyThreadTurboModuleFactoryByNameMap —— 那条路径在
 *             RNOH 0.84.4 上实测不生效（hasModule 查不到，报
 *             「Couldn't find Turbo Module on the ArkTs side」）。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyKeychainTurboModule } from './MonkeyKeychainTurboModule';

/** 工厂：按名字创建模块，只有我们的名字返回实例。 */
class KeychainTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyKeychainTurboModule.NAME) {
      return new MonkeyKeychainTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyKeychainTurboModule.NAME;
  }
}

export class KeychainPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    // 注册成功的唯一可见证据：hilog 里能看到这一行
    console.info(`[keychain] 注册 TurboModule ${MonkeyKeychainTurboModule.NAME}`);
    return new KeychainTurboModulesFactory(ctx);
  }
}

export default KeychainPackage;
