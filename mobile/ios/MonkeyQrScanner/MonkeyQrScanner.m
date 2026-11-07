//
//  MonkeyQrScanner.m
//
//  [INPUT]: 依赖 React 的 RCTBridgeModule。
//  [OUTPUT]: 把 Swift 实现的 MonkeyQrScanner 暴露给 JS。
//  [POS]: Swift 与 RN 桥接的中转；纯 Swift 类没有 +load，靠这里注册。
//  [PROTOCOL]:
//    1. RN 0.84 在 bridgeless 下默认开启 TurboModule interop，
//       legacy 模块仍能被 `NativeModules.MonkeyQrScanner` 取到，不需要 codegen。
//    2. RCT_EXTERN_MODULE 自己会展开成 `Foo : Super @end`，
//       前面必须写 `@interface `，后面不能再写 `@interface`。
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(MonkeyQrScanner, NSObject)

RCT_EXTERN_METHOD(scan:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(decodeImage:(NSString *)base64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
