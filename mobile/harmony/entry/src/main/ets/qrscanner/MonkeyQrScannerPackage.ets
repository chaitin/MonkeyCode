/**
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 TurboModulesFactory。
 * [OUTPUT]: 把 MonkeyQrScanner 这个 TurboModule 注册进 RNOH。
 * [POS]: 鸿蒙侧扫码模块的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 名称必须与 JS 侧 NativeModules.MonkeyQrScanner 逐字一致，
 *      写错不会编译失败，运行时只会拿到 undefined。
 *   2. 覆写 createAnyThreadTurboModuleFactory，**不要用
 *      getAnyThreadTurboModuleFactoryByNameMap**（RNOH 0.84.4 上注册不上）。
 *   3. CPP 侧还要在 cpp/MonkeyNativePackage.h 加一条分支，
 *      只做 ArkTS 侧时 hasModule 为 true，但工厂找不到创建者。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyQrScannerTurboModule } from './MonkeyQrScannerTurboModule';

class QrScannerTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyQrScannerTurboModule.NAME) {
      return new MonkeyQrScannerTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyQrScannerTurboModule.NAME;
  }
}

export class MonkeyQrScannerPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new QrScannerTurboModulesFactory(ctx);
  }
}

export default MonkeyQrScannerPackage;
