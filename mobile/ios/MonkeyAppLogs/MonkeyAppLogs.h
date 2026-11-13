#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

/**
 * [INPUT]: 依赖应用私有目录、UIKit 生命周期通知与 Network 框架。
 * [OUTPUT]: 实时追加运行日志，列目录，并把单个文件打包成 ZIP 交给系统分享。
 * [POS]: iOS 侧运行日志的唯一入口；JS 通过 NativeModules.MonkeyAppLogs 调用。
 * [PROTOCOL]: 事件与保留策略见 mobile/docs/APP-LOGGING.md 第 6 节。
 */
@interface MonkeyAppLogs : NSObject <RCTBridgeModule>

/** 在 didFinishLaunching 里调用；重复调用无副作用。 */
+ (void)start;

/** 供同进程原生模块写一条事件；字段只允许标量。 */
+ (void)emit:(NSString *)event level:(NSString *)level fields:(NSDictionary *)fields;

@end
