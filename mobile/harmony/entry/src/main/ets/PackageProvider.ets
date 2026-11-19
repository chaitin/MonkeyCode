/**
 * [INPUT]: 依赖 RNOH autolinking 生成的 RNOHPackagesFactory、screens 的鸿蒙包，
 *          以及 safe-area-context 与 async-storage 的鸿蒙移植包。
 * [OUTPUT]: 组装出 RNOH 初始化要用的原生包清单。
 * [POS]: 鸿蒙侧原生模块的唯一注册点；漏一个不会编译失败，而是运行时白屏。
 * [PROTOCOL]:
 *   1. 任何 RN 原生模块要在鸿蒙上跑，都必须同时具备三样东西：
 *      npm 侧的鸿蒙移植包（提供 harmony/*.har）+ oh-package.json5 的 file: 依赖
 *      + 在这里 new 出它的 Package。缺第三样时日志里是
 *      「Turbo Module 'X' not found」/「Couldn't find ComponentJSIBinder for: Y」。
 *   2. **SafeAreaProvider 是 App 的根组件**，缺 safe-area 包时整个界面渲染不出来
 *      （真机表现为打开就白屏），所以这两个包不是可选项。
 *   3. 本仓自己写的模块（deviceinfo / keychain）不走 npm 移植包，
 *      直接是本目录下的 .ets，注册方式一致。
 */

import type { RNPackageContext, RNOHPackage } from '@rnoh/react-native-openharmony';
import { createRNOHPackages as createRNOHPackagesAutolinking } from './RNOHPackagesFactory';
import RNOHScreensPackage from '@react-native-ohos/react-native-screens';
/*
  两个移植包都是 default export（5.6.5 / 3.0.0 起），按 default 引入：
  命名导出的形态属于旧版 RNOH（Package 基类不同），混用会编译失败。
*/
import SafeAreaViewPackage from '@react-native-ohos/react-native-safe-area-context';
import AsyncStoragePackage from '@react-native-ohos/async-storage';
/*
  crypto.getRandomValues：PKCE 的 code_verifier 要用，Hermes 不提供。
  上游 react-native-get-random-values 在鸿蒙没有原生模块（getEnforcing 会抛
  Invariant Violation），必须用 @react-native-ohos 这份三端合一的包。
*/
import RNGetRandomValuesPackage from '@react-native-ohos/react-native-get-random-values';
/*
  本仓自己的原生模块：读 HarmonyOS 的系统版本与设备名，供客户端信息上报使用。
  ArkTS 侧的 deviceInfo/distributedDeviceManager 无法直接从 JS 调，
  必须经 TurboModule 暴露（见 deviceinfo/MonkeyDeviceInfoTurboModule.ets）。
*/
import MonkeyDeviceInfoPackage from './deviceinfo/MonkeyDeviceInfoPackage';
/*
  凭据存储：鸿蒙没有 react-native-keychain 的移植包，用 AssetStoreKit 自己实现。
  没有它时登录直接失败（secure_store_unavailable），所以和 safe-area 一样不是可选项。
*/
import KeychainPackage from './keychain/KeychainPackage';
/*
  系统文件选择与上传：鸿蒙没有 react-native 的通用选择器，
  用 CoreFileKit 的 DocumentViewPicker + fileIo + cryptoFramework 自己实现。
*/
import FileTransferPackage from './filetransfer/FileTransferPackage';
/*
  系统栏适配：状态栏/导航栏透明 + 图标明暗跟随应用主题。
  鸿蒙适配版 <StatusBar> 也会写窗口属性，JS 层必须同样使用透明背景，
  避免覆盖此模块的设置。
*/
import MonkeySystemBarsPackage from './systembars/MonkeySystemBarsPackage';
import NativeNavigationPackage from './navigation/NativeNavigationPackage';
/*
  扫码配对：系统相机拍照 + Image Kit 读像素，识别在 JS 侧用 jsQR 完成。
  相机不是配对的前置条件，模块不可用时 JS 会退到系统相机深链或粘贴链接。
*/
import MonkeyQrScannerPackage from './qrscanner/MonkeyQrScannerPackage';
import MonkeyHoldingHandPackage from './holdinghand/MonkeyHoldingHandPackage';
/*
  运行日志：实时落盘 + 崩溃事件订阅。没有它时设置页的「APP 运行数据」
  整节不显示，日志也不会落盘（JS 侧会退化成只输出到控制台）。
*/
import MonkeyAppLogsPackage from './applogs/MonkeyAppLogsPackage';
/*
  TLS 信任策略：产品 CA 只用于本机服务端来源，其余走系统根。
  没有它时用自签证书的服务器连不上（HTTP 与 WebSocket 都是）。
*/
import MonkeyTlsPackage from './tls/MonkeyTlsPackage';
/*
  剪贴板：RNOH 没有实现 RN 的 Clipboard TurboModule，JS 侧调 Clipboard.setString
  既不报错也不生效，界面还会弹「已复制」。这里补一个原生实现。
*/
import MonkeyClipboardPackage from './clipboard/MonkeyClipboardPackage';

export function getRNOHPackages(ctx: RNPackageContext): RNOHPackage[] {
  return [
    ...createRNOHPackagesAutolinking(ctx),
    new RNOHScreensPackage(ctx),
    new SafeAreaViewPackage(ctx),
    new AsyncStoragePackage(ctx),
    new RNGetRandomValuesPackage(ctx),
    new MonkeyDeviceInfoPackage(ctx),
    new KeychainPackage(ctx),
    new FileTransferPackage(ctx),
    new MonkeySystemBarsPackage(ctx),
    new NativeNavigationPackage(ctx),
    new MonkeyQrScannerPackage(ctx),
    new MonkeyHoldingHandPackage(ctx),
    new MonkeyAppLogsPackage(ctx),
    new MonkeyTlsPackage(ctx),
    new MonkeyClipboardPackage(ctx),
  ];
}
