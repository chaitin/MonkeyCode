/**
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 AnyThreadTurboModuleFactory。
 * [OUTPUT]: 把 MonkeyClipboard 这个 TurboModule 注册进 RNOH。
 * [POS]: 鸿蒙侧剪贴板模块的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 注册方式与 deviceinfo / tls 一致：覆写 createAnyThreadTurboModuleFactory。
 *   2. 还需要 CPP 侧的 Package（见 cpp/MonkeyNativePackage.h）。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyClipboardTurboModule } from './MonkeyClipboardTurboModule';

class ClipboardTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === MonkeyClipboardTurboModule.NAME) {
      return new MonkeyClipboardTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === MonkeyClipboardTurboModule.NAME;
  }
}

export class MonkeyClipboardPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new ClipboardTurboModulesFactory(ctx);
  }
}

export default MonkeyClipboardPackage;
