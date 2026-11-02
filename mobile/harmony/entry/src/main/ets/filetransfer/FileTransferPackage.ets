/**
 * 文件选择与上传模块的 RNOH Package。
 *
 * [INPUT]: 依赖 RNOH 的 RNOHPackage 与 MonkeyFileTransferTurboModule。
 * [OUTPUT]: TurboModule 名 `MonkeyFileTransfer` 可被 JS 侧取到。
 * [POS]: 鸿蒙侧附件链路的注册点；由 PackageProvider 挂进原生包清单。
 * [PROTOCOL]:
 *   1. 注册方式与 async-storage / keychain 一致：覆写
 *      createAnyThreadTurboModuleFactory 并返回自带工厂的实例。
 *   2. **还必须补 CPP 侧**（cpp/MonkeyNativePackage.h）。只做 ArkTS 侧时
 *      hasModule 返回 true，但 TurboModuleFactory 找不到 C++ 创建者，
 *      运行时报「Couldn't find Turbo Module on the ArkTs side」。
 *   3. 名称必须与 JS 侧 src/native/file-transfer.ts 逐字一致。
 */

import { AnyThreadTurboModuleFactory, RNOHPackage } from '@rnoh/react-native-openharmony';
import type {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony';
import { MonkeyFileTransferTurboModule } from './MonkeyFileTransferTurboModule';

class FileTransferTurboModulesFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    if (name === 'MonkeyFileTransfer') {
      return new MonkeyFileTransferTurboModule(this.ctx);
    }
    return null;
  }

  hasTurboModule(name: string): boolean {
    return name === 'MonkeyFileTransfer';
  }
}

export class FileTransferPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(
    ctx: AnyThreadTurboModuleContext,
  ): AnyThreadTurboModuleFactory {
    return new FileTransferTurboModulesFactory(ctx);
  }
}

export default FileTransferPackage;
