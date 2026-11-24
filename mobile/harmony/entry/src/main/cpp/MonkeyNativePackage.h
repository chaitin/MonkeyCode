/**
 * 关键资产（keychain）TurboModule 的 CPP 侧胶水。
 *
 * [INPUT]: 依赖 RNOH 的 Package 与 ArkTSTurboModule。
 * [OUTPUT]: 声明本仓自写 TurboModule 的 CPP 包装类与 Package（keychain / deviceinfo），
 *           让 JS 侧可以通过 TurboModuleRegistry.get(<名字>) 拿到它们。
 * [POS]: 鸿蒙 TurboModule 的 CPP 侧注册点；ArkTS 实现在
 *        harmony/entry/src/main/ets/keychain/MonkeyKeychainTurboModule.ets。
 * [PROTOCOL]:
 *   1. **RNOH 的 TurboModule 必须两侧都注册**。只写 ArkTS 侧时，
 *      hasModule 能返回 true，但 TurboModuleFactory 找不到 CPP 侧的创建者，
 *      运行时报「Couldn't find Turbo Module on the ArkTs side … linked on the CPP side?」。
 *      纯 ArkTS 模块的 CPP 侧不需要任何逻辑，只是把它包成 ArkTSTurboModule。
 *   2. 每个方法都要在 methodMap_ 里登记，否则 JS 调用时会报方法不存在。
 *      返回 Promise 的用 ARK_ASYNC_METHOD_METADATA，同步用 ARK_METHOD_METADATA。
 *   3. 方法名与 ArkTS 侧的 async 方法名逐字一致；个数（argc）也必须是调用方实参个数。
 */

#pragma once

#include "RNOH/ArkTSTurboModule.h"
#include "RNOH/Package.h"

namespace rnoh {

/**
 * ArkTS 侧 MonkeyKeychainTurboModule 的 CPP 包装。
 *
 * 自身不含业务逻辑：所有调用都转给 ArkTS。这里只需要登记方法表。
 */
class MonkeyKeychainTurboModule : public ArkTSTurboModule {
 public:
  MonkeyKeychainTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    // 顺序与 JS 侧无关，但名字与实参个数必须对得上
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(hasGenericPassword, 1),
        ARK_ASYNC_METHOD_METADATA(setGenericPassword, 3),
        ARK_ASYNC_METHOD_METADATA(getGenericPassword, 1),
        ARK_ASYNC_METHOD_METADATA(resetGenericPassword, 1),
    };
  }
};

/**
 * ArkTS 侧 MonkeyDeviceInfoTurboModule 的 CPP 包装。
 *
 * getInfo() 是同步方法（ArkTS 侧直接 return 对象），所以用 ARK_METHOD_METADATA
 * 而不是 ARK_ASYNC_METHOD_METADATA —— 用错的话 JS 会拿到一个 Promise 而不是对象。
 */
class MonkeyDeviceInfoTurboModule : public ArkTSTurboModule {
 public:
  MonkeyDeviceInfoTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_METHOD_METADATA(getInfo, 0),
    };
  }
};

/**
 * ArkTS 侧 MonkeyTlsTurboModule 的 CPP 包装。
 *
 * setOrigin / currentOrigin 都是同步方法（ArkTS 侧直接 return），
 * 所以用 ARK_METHOD_METADATA —— 用错的话 JS 会拿到一个 Promise 而不是值。
 */
class MonkeyTlsTurboModule : public ArkTSTurboModule {
 public:
  MonkeyTlsTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_METHOD_METADATA(setOrigin, 1),
        ARK_METHOD_METADATA(currentOrigin, 0),
    };
  }
};

/**
 * ArkTS 侧 MonkeyClipboardTurboModule 的 CPP 包装。
 *
 * setString 是同步方法（ArkTS 侧直接 return），getString 返回 Promise
 * （async 方法），所以两者用不同的元数据宏——用错的话 JS 会拿到错误形状。
 */
class MonkeyClipboardTurboModule : public ArkTSTurboModule {
 public:
  MonkeyClipboardTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_METHOD_METADATA(setString, 1),
        ARK_ASYNC_METHOD_METADATA(getString, 0),
    };
  }
};

/**
 * ArkTS 侧 MonkeyFileTransferTurboModule 的 CPP 包装。
 *
 * 全部方法都返回 Promise（ArkTS 侧是 async），所以都用 ARK_ASYNC_METHOD_METADATA。
 * argc 与 JS 侧调用实参个数一致。
 *
 * **新增方法时必须同时改三处**：
 *   1. 本文件的 methodMap_（漏了就在 JS 侧拿到 undefined，调用报
 *      "undefined is not a function"）；
 *   2. ArkTS 侧 MonkeyFileTransferTurboModule.ets 的同名方法；
 *   3. src/native/file-transfer.ts 的 NativeFileTransfer 接口。
 */
class MonkeyFileTransferTurboModule : public ArkTSTurboModule {
 public:
  MonkeyFileTransferTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(pick, 0),
        ARK_ASYNC_METHOD_METADATA(pickImage, 0),
        ARK_ASYNC_METHOD_METADATA(downloadDocument, 4),
        // 下载到缓存并返回本地地址，供 <Image> 渲染远程图片
        ARK_ASYNC_METHOD_METADATA(cacheRemoteImage, 5),
        // 本地文件缓存的统计与清理（设置 → 本机缓存）
        ARK_ASYNC_METHOD_METADATA(cacheUsage, 0),
        ARK_ASYNC_METHOD_METADATA(clearCache, 1),
        // 下载到缓存后交给外部应用打开；不弹保存位置选择器
        ARK_ASYNC_METHOD_METADATA(openRemoteDocument, 4),
        ARK_ASYNC_METHOD_METADATA(documentAction, 2),
        ARK_ASYNC_METHOD_METADATA(digest, 1),
        ARK_ASYNC_METHOD_METADATA(upload, 1),
    };
  }
};

/**
 * ArkTS 侧 MonkeySystemBarsTurboModule 的 CPP 包装。
 *
 * setDarkTheme 是 async（内部 await setWindowSystemBarProperties），
 * 所以用 ARK_ASYNC_METHOD_METADATA。
 */
class MonkeySystemBarsTurboModule : public ArkTSTurboModule {
 public:
  MonkeySystemBarsTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(setDarkTheme, 1),
    };
  }
};

/**
 * ArkTS 侧 MonkeyQrScannerTurboModule 的 CPP 包装。
 *
 * scan 返回 Promise，所以用 ARK_ASYNC_METHOD_METADATA；参数个数为 0。
 */
class MonkeyQrScannerTurboModule : public ArkTSTurboModule {
 public:
  MonkeyQrScannerTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(scan, 0),
        ARK_ASYNC_METHOD_METADATA(decodeImage, 1),
    };
  }
};

/**
 * 按名字创建本仓的 TurboModule。
 *
 * 新增模块时在这里加一条分支即可；ArkTS 侧对应位置见
 * harmony/entry/src/main/ets/PackageProvider.ets。
 */
class MonkeyNativeNavigationTurboModule : public ArkTSTurboModule {
 public:
  MonkeyNativeNavigationTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = { ARK_ASYNC_METHOD_METADATA(navigate, 1), ARK_ASYNC_METHOD_METADATA(isPageReady, 1) };
  }
};

class MonkeyHoldingHandTurboModule : public ArkTSTurboModule {
 public:
  MonkeyHoldingHandTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = { ARK_METHOD_METADATA(start, 0), ARK_METHOD_METADATA(stop, 0) };
  }
};

/**
 * ArkTS 侧 MonkeyAppLogsTurboModule 的 CPP 包装。
 *
 * 三个同步方法用 ARK_METHOD_METADATA，两个返回 Promise 的用 ARK_ASYNC_METHOD_METADATA。
 * argc 与 JS 实参一致：append 一个字符串、share 一个文件名，其余无参。
 */
class MonkeyAppLogsTurboModule : public ArkTSTurboModule {
 public:
  MonkeyAppLogsTurboModule(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_METHOD_METADATA(launchId, 0),
        ARK_METHOD_METADATA(currentFile, 0),
        ARK_METHOD_METADATA(append, 1),
        ARK_ASYNC_METHOD_METADATA(list, 0),
        ARK_ASYNC_METHOD_METADATA(share, 1),
    };
  }
};

class MonkeyTurboModuleFactoryDelegate : public TurboModuleFactoryDelegate {
 public:
  SharedTurboModule createTurboModule(Context ctx, const std::string& name) const override {
    if (name == "MonkeyHoldingHand") {
      return std::make_shared<MonkeyHoldingHandTurboModule>(ctx, name);
    }
    if (name == "MonkeyNativeNavigation") {
      return std::make_shared<MonkeyNativeNavigationTurboModule>(ctx, name);
    }
    if (name == "MonkeyKeychain") {
      return std::make_shared<MonkeyKeychainTurboModule>(ctx, name);
    }
    if (name == "MonkeyDeviceInfo") {
      return std::make_shared<MonkeyDeviceInfoTurboModule>(ctx, name);
    }
    if (name == "MonkeyTls") {
      return std::make_shared<MonkeyTlsTurboModule>(ctx, name);
    }
    if (name == "MonkeyClipboard") {
      return std::make_shared<MonkeyClipboardTurboModule>(ctx, name);
    }
    if (name == "MonkeyFileTransfer") {
      return std::make_shared<MonkeyFileTransferTurboModule>(ctx, name);
    }
    if (name == "MonkeySystemBars") {
      return std::make_shared<MonkeySystemBarsTurboModule>(ctx, name);
    }
    if (name == "MonkeyQrScanner") {
      return std::make_shared<MonkeyQrScannerTurboModule>(ctx, name);
    }
    if (name == "MonkeyAppLogs") {
      return std::make_shared<MonkeyAppLogsTurboModule>(ctx, name);
    }
    return nullptr;
  }
};

/**
 * 本仓自写模块的 Package。
 *
 * 只提供 TurboModule，没有自定义 View，所以不覆写组件相关的工厂方法。
 */
class MonkeyNativePackage : public Package {
 public:
  explicit MonkeyNativePackage(Package::Context ctx) : Package(ctx) {}

  std::unique_ptr<TurboModuleFactoryDelegate> createTurboModuleFactoryDelegate() override {
    return std::make_unique<MonkeyTurboModuleFactoryDelegate>();
  }
};

} // namespace rnoh
