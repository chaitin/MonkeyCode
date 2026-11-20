//
//  MonkeyFileTransfer.m
//
//  [INPUT]: 依赖 React 的 RCTBridgeModule / RCTEventEmitter。
//  [OUTPUT]: 把 Swift 实现的 MonkeyFileTransfer 暴露给 JS。
//  [POS]: Swift 与 RN 桥接的中转；纯 Swift 类没有 +load，靠这里注册。
//  [PROTOCOL]:
//    1. RN 0.84 在 bridgeless 下默认开启 TurboModule interop
//       （RCTRootViewFactory.mm 里 RCTEnableTurboModuleInterop(YES)），
//       所以这种 legacy 模块仍能被 `NativeModules.MonkeyFileTransfer` 取到，
//       不需要 codegen。等 RN 移除 interop 时再改写成 codegen 的 TurboModule。
//    2. RCT_EXTERN_MODULE 自己会展开成 `Foo : Super @end`，
//       所以前面必须写 `@interface `、后面不能再写 `@interface`。
//       写成 `@interface RCT_EXTERN_MODULE (Foo, Bar)`（带空格与括号）编译不过。
//    3. 展开后的 RCT_EXPORT_MODULE_NO_LOAD 用 __attribute__((constructor))
//       调 RCTRegisterModule，模块因此能被自动发现，不需要额外注册。
//

#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

// 父类必须是 RCTEventEmitter：要往 JS 发上传进度事件
@interface RCT_EXTERN_MODULE(MonkeyFileTransfer, RCTEventEmitter)
RCT_EXTERN_METHOD(documentAction:(NSString *)uri share:(BOOL)share resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(downloadDocument:(NSString *)name url:(NSString *)url transferId:(NSString *)transferId resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(pick:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(pickImage:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(digest:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(upload:(NSDictionary *)options
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
