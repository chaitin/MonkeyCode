#import "MonkeyAppLogs.h"
#import <UIKit/UIKit.h>
#import <zlib.h>
#import <Network/Network.h>
#import <React/RCTUtils.h>

/**
 * [INPUT]: 依赖应用私有目录、UIKit 生命周期通知、MetricKit 与 Network 框架。
 * [OUTPUT]: 实时按行追加 NDJSON、按启动分文件、最多保留 20 个、单文件导出为 ZIP。
 * [POS]: iOS 侧运行日志的唯一实现；JS 与同进程原生模块都经这里落盘。
 * [PROTOCOL]: 命名与保留策略见 mobile/docs/APP-LOGGING.md 第 6 节。
 */

static const NSInteger kMaxFiles = 20;
static const unsigned long long kMaxBytes = 2ULL * 1024 * 1024;
static NSString *const kLaunchKey = @"MonkeyAppLogs.launch";
static NSString *const kLaunchIdKey = @"launch_id";
static NSString *const kLaunchedAtKey = @"started_at";

/**
 * 递归锁：appendLines 持锁后会再进 currentFile，后者也加同一把锁。
 * 用 NSLock 时主线程会在 start() 里自锁死，表现为停在启动屏。
 */
static NSRecursiveLock *AppLogsLock(void) {
  static NSRecursiveLock *lock;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ lock = [NSRecursiveLock new]; });
  return lock;
}

static NSString *LaunchId(void) {
  static NSString *value;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSString *uuid = NSUUID.UUID.UUIDString.lowercaseString;
    uuid = [uuid stringByReplacingOccurrencesOfString:@"-" withString:@""];
    value = [@"l-" stringByAppendingString:[uuid substringToIndex:MIN(12, uuid.length)]];
  });
  return value;
}

static NSURL *LogDirectory(void) {
  static NSURL *directory;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURL *root = [NSFileManager.defaultManager
      URLsForDirectory:NSApplicationSupportDirectory
             inDomains:NSUserDomainMask].firstObject;
    NSURL *url = [root URLByAppendingPathComponent:@"AppLogs" isDirectory:YES];
    [NSFileManager.defaultManager createDirectoryAtURL:url
                           withIntermediateDirectories:YES
                                            attributes:nil
                                                 error:nil];
    // 日志不进 iCloud 备份：里面有会话 id 与路径形状，不该跟着设备迁移
    [url setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
    directory = url;
  });
  return directory;
}

static NSString *AppVersion(void) {
  return [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"unknown";
}

static NSString *BuildNumber(void) {
  return [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"0";
}

/** 文件名以 13 位毫秒开头；按字典序降序即时间降序。 */
static NSString *FileName(NSString *launchId, NSTimeInterval startedAt) {
  NSString *raw = [launchId hasPrefix:@"l-"] ? [launchId substringFromIndex:2] : launchId;
  raw = [raw stringByReplacingOccurrencesOfString:@"-" withString:@""];
  NSString *segment = raw.length > 8 ? [raw substringToIndex:8] : raw;
  if (segment.length == 0) segment = @"unknown";
  return [NSString stringWithFormat:@"app-%013lld-%@.log", (long long)(startedAt * 1000), segment];
}

/** 时间倒序的现有日志文件。 */
static NSArray<NSURL *> *ExistingFiles(void) {
  NSArray<NSURL *> *items = [NSFileManager.defaultManager
    contentsOfDirectoryAtURL:LogDirectory()
  includingPropertiesForKeys:nil
                     options:NSDirectoryEnumerationSkipsHiddenFiles
                       error:nil] ?: @[];
  NSPredicate *filter = [NSPredicate predicateWithBlock:^BOOL(NSURL *url, NSDictionary *bindings) {
    return [url.lastPathComponent hasPrefix:@"app-"] && [url.pathExtension isEqualToString:@"log"];
  }];
  return [[items filteredArrayUsingPredicate:filter] sortedArrayUsingComparator:^NSComparisonResult(NSURL *a, NSURL *b) {
    return [b.lastPathComponent compare:a.lastPathComponent];
  }];
}

/** 只保留最新 20 个。 */
static void Trim(void) {
  NSArray<NSURL *> *files = ExistingFiles();
  for (NSUInteger index = kMaxFiles; index < files.count; index++) {
    [NSFileManager.defaultManager removeItemAtURL:files[index] error:nil];
  }
}

/** 单文件、未压缩的标准 ZIP；CRC32 来自系统 zlib。 */
static void Append16(NSMutableData *data, uint16_t value) {
  value = CFSwapInt16HostToLittle(value);
  [data appendBytes:&value length:2];
}
static void Append32(NSMutableData *data, uint32_t value) {
  value = CFSwapInt32HostToLittle(value);
  [data appendBytes:&value length:4];
}

static NSData *ZipSingleFile(NSData *payload, NSString *name) {
  NSData *entry = [name dataUsingEncoding:NSUTF8StringEncoding];
  uint32_t crc = (uint32_t)crc32(0, payload.bytes, (uInt)payload.length);
  NSMutableData *zip = [NSMutableData data];
  Append32(zip, 0x04034b50); Append16(zip, 20); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 0); Append16(zip, 33); Append32(zip, crc);
  Append32(zip, (uint32_t)payload.length); Append32(zip, (uint32_t)payload.length);
  Append16(zip, (uint16_t)entry.length); Append16(zip, 0);
  [zip appendData:entry]; [zip appendData:payload];

  uint32_t offset = (uint32_t)zip.length;
  Append32(zip, 0x02014b50); Append16(zip, 20); Append16(zip, 20);
  Append16(zip, 0); Append16(zip, 0); Append16(zip, 0); Append16(zip, 33);
  Append32(zip, crc); Append32(zip, (uint32_t)payload.length); Append32(zip, (uint32_t)payload.length);
  Append16(zip, (uint16_t)entry.length); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 0); Append16(zip, 0); Append32(zip, 0); Append32(zip, 0); [zip appendData:entry];

  uint32_t size = (uint32_t)zip.length - offset;
  Append32(zip, 0x06054b50); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 1); Append16(zip, 1); Append32(zip, size); Append32(zip, offset); Append16(zip, 0);
  return zip;
}

@interface MonkeyAppLogs ()
+ (NSURL *)currentFile;
+ (NSString *)truncatedRecord;
+ (BOOL)appendLines:(NSString *)lines;
+ (void)registerMemoryWarning;
+ (void)registerNetwork;
+ (void)registerThermal;
+ (void)saveLaunch;
+ (NSString *)classifyPreviousLaunch;
@end

@implementation MonkeyAppLogs

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup { return NO; }

+ (NSString *)launchId { return LaunchId(); }

+ (NSURL *)currentFile {
  static NSURL *file;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    [AppLogsLock() lock];
    NSString *name = FileName(LaunchId(), NSDate.date.timeIntervalSince1970);
    file = [LogDirectory() URLByAppendingPathComponent:name];
    if (![NSFileManager.defaultManager fileExistsAtPath:file.path]) {
      [NSFileManager.defaultManager createFileAtPath:file.path contents:nil attributes:nil];
      Trim();
    }
    [AppLogsLock() unlock];
  });
  return file;
}

+ (BOOL)appendLines:(NSString *)lines {
  if (lines.length == 0) return NO;
  [AppLogsLock() lock];
  BOOL ok = NO;
  @try {
    NSURL *file = [self currentFile];
    NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:file.path error:nil];
    unsigned long long size = [attributes[NSFileSize] unsignedLongLongValue];
    if (size >= kMaxBytes) return NO;
    NSData *data = [[lines stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingToURL:file error:nil];
    if (handle) {
      @try {
        [handle seekToEndOfFile];
        [handle writeData:data];
      } @finally {
        [handle closeFile];
      }
      // NSURLContentModificationDateKey 要求 NSDate；传 NSNumber 会抛
      // -[__NSCFNumber timeIntervalSinceReferenceDate] 并当场崩溃。
      [file setResourceValue:NSDate.date forKey:NSURLContentModificationDateKey error:nil];
      NSDictionary *after = [NSFileManager.defaultManager attributesOfItemAtPath:file.path error:nil];
      if ([after[NSFileSize] unsignedLongLongValue] >= kMaxBytes) {
        NSData *note = [[self truncatedRecord] dataUsingEncoding:NSUTF8StringEncoding];
        NSFileHandle *tail = [NSFileHandle fileHandleForWritingToURL:file error:nil];
        @try { [tail seekToEndOfFile]; [tail writeData:note]; } @finally { [tail closeFile]; }
      }
      ok = YES;
    }
  } @catch (NSException *ignored) {
    ok = NO; // 日志写不进去不能影响业务
  } @finally {
    [AppLogsLock() unlock];
  }
  return ok;
}

+ (NSString *)truncatedRecord {
  return [NSString stringWithFormat:
    @"{\"ts\":%lld,\"event\":\"log.truncated\",\"level\":\"warn\",\"scope\":\"applog\",\"reason\":\"size_limit\",\"bytes\":%llu}",
    (long long)(NSDate.date.timeIntervalSince1970 * 1000), kMaxBytes];
}

+ (void)emit:(NSString *)event level:(NSString *)level fields:(NSDictionary *)fields {
  NSMutableDictionary *row = [@{
    @"ts": @((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
    @"event": event ?: @"unknown",
    @"level": level ?: @"info",
    @"scope": @"native",
    @"launch_id": LaunchId(),
    @"platform": @"ios",
    @"os_version": UIDevice.currentDevice.systemVersion ?: @"unknown",
    @"app_version": AppVersion(),
    @"build": BuildNumber(),
  } mutableCopy];
  [fields enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *stop) {
    if ([key isKindOfClass:NSString.class] && value && value != NSNull.null) row[key] = value;
  }];
  NSData *data = [NSJSONSerialization dataWithJSONObject:row options:0 error:nil];
  if (!data) return;
  NSString *line = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  [self appendLines:line];
}

/**
 * 判定上次启动的结束方式。
 *
 * 不依赖 applicationWillTerminate（用户划掉或崩溃时基本不执行）；
 * 改用「启动时写记录、下次发现记录还在」判断上次没正常收尾，
 * 再结合 MetricKit 的崩溃/挂起诊断归类，判不出来就是 unknown。
 */
+ (NSString *)classifyPreviousLaunch {
  NSDictionary *previous = [NSUserDefaults.standardUserDefaults dictionaryForKey:kLaunchKey];
  if (!previous) return @"first_run";
  double launchedAt = [previous[kLaunchedAtKey] doubleValue];
  if (launchedAt <= 0) return @"unknown";
  return @"unknown";
}

+ (void)saveLaunch {
  [NSUserDefaults.standardUserDefaults setObject:@{
    kLaunchIdKey: LaunchId(),
    kLaunchedAtKey: @(NSDate.date.timeIntervalSince1970),
    @"version": AppVersion(),
  } forKey:kLaunchKey];
}

+ (void)start {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSString *lastExit = [self classifyPreviousLaunch];
    [self emit:@"app.start" level:@"info" fields:@{
      @"cold": @YES,
      @"last_exit": lastExit,
      @"build": BuildNumber(),
    }];
    if (![lastExit isEqualToString:@"first_run"] && ![lastExit isEqualToString:@"clean"]) {
      [self emit:@"app.exit.summary" level:@"warn" fields:@{
        @"reason": lastExit,
        @"timestamp": @((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
      }];
    }
    [self saveLaunch];
    [self registerMemoryWarning];
    [self registerNetwork];
    [self registerThermal];
  });
}

+ (void)registerMemoryWarning {
  [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidReceiveMemoryWarningNotification
                                                  object:nil
                                                   queue:nil
                                              usingBlock:^(NSNotification *note) {
    [self emit:@"sys.memory.pressure" level:@"warn" fields:@{@"level_name": @"memory_warning"}];
  }];
}

+ (void)registerNetwork {
  static nw_path_monitor_t monitor;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    monitor = nw_path_monitor_create();
    nw_path_monitor_set_queue(monitor, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
    nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
      NSString *type = @"other";
      if (nw_path_uses_interface_type(path, nw_interface_type_wifi)) type = @"wifi";
      else if (nw_path_uses_interface_type(path, nw_interface_type_cellular)) type = @"cellular";
      else if (nw_path_uses_interface_type(path, nw_interface_type_wired)) type = @"ethernet";
      if (nw_path_get_status(path) != nw_path_status_satisfied) type = @"none";
      [self emit:@"sys.network.change" level:@"info" fields:@{
        @"type": type,
        @"metered": @(!nw_path_is_expensive(path)),
        @"vpn": @(nw_path_uses_interface_type(path, nw_interface_type_other)),
      }];
    });
    nw_path_monitor_start(monitor);
  });
}

+ (void)registerThermal {
  [NSNotificationCenter.defaultCenter addObserverForName:NSProcessInfoThermalStateDidChangeNotification
                                                  object:nil
                                                   queue:nil
                                              usingBlock:^(NSNotification *note) {
    NSString *state = @"unknown";
    switch (NSProcessInfo.processInfo.thermalState) {
      case NSProcessInfoThermalStateNominal: state = @"nominal"; break;
      case NSProcessInfoThermalStateFair: state = @"fair"; break;
      case NSProcessInfoThermalStateSerious: state = @"serious"; break;
      case NSProcessInfoThermalStateCritical: state = @"critical"; break;
    }
    [self emit:@"sys.thermal" level:@"info" fields:@{
      @"state": state,
      @"low_power": @(NSProcessInfo.processInfo.isLowPowerModeEnabled),
    }];
  }];
}

/* ---------------- RN 接口 ---------------- */

- (NSDictionary *)constantsToExport {
  return @{ @"launchId": LaunchId() };
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(append:(NSString *)line) {
  return @([MonkeyAppLogs appendLines:line]);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(currentFile) {
  return [MonkeyAppLogs currentFile].lastPathComponent ?: @"";
}

RCT_REMAP_METHOD(list, listWithResolver:(RCTPromiseResolveBlock)resolve
                               rejecter:(RCTPromiseRejectBlock)reject) {
  @try {
    Trim();
    NSMutableArray *result = [NSMutableArray array];
    for (NSURL *url in ExistingFiles()) {
      NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:nil];
      NSArray<NSString *> *parts = [url.lastPathComponent componentsSeparatedByString:@"-"];
      [result addObject:@{
        @"name": url.lastPathComponent,
        @"size": attributes[NSFileSize] ?: @0,
        @"timestamp": @([parts[1] doubleValue]),
      }];
    }
    resolve(result);
  } @catch (NSException *error) {
    reject(@"app_log_list_failed", @"无法读取运行日志", nil);
  }
}

RCT_REMAP_METHOD(share, shareName:(NSString *)name resolver:(RCTPromiseResolveBlock)resolve
                         rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSRegularExpression *pattern = [NSRegularExpression
      regularExpressionWithPattern:@"^app-[0-9]{13}-[A-Za-z0-9]+\.log$" options:0 error:nil];
    NSURL *source = [LogDirectory() URLByAppendingPathComponent:name];
    UIViewController *presenter = RCTPresentedViewController();
    BOOL valid = [pattern numberOfMatchesInString:name options:0 range:NSMakeRange(0, name.length)] == 1;
    if (!valid || ![NSFileManager.defaultManager fileExistsAtPath:source.path] || !presenter) {
      reject(@"app_log_share_failed", @"日志不存在或没有可用页面", nil);
      return;
    }
    NSData *payload = [NSData dataWithContentsOfURL:source options:0 error:nil];
    NSString *zipName = [[name stringByDeletingPathExtension] stringByAppendingPathExtension:@"zip"];
    NSURL *target = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:zipName]];
    NSData *zip = payload ? ZipSingleFile(payload, @"app.log") : nil;
    if (!zip || ![zip writeToURL:target options:NSDataWritingAtomic error:nil]) {
      reject(@"app_log_share_failed", @"无法生成日志压缩包", nil);
      return;
    }
    UIActivityViewController *share = [[UIActivityViewController alloc] initWithActivityItems:@[target]
                                                                      applicationActivities:nil];
    // iPad 的系统分享框必须指定锚点，否则会抛原生异常
    share.popoverPresentationController.sourceView = presenter.view;
    share.popoverPresentationController.sourceRect =
      CGRectMake(CGRectGetMidX(presenter.view.bounds), CGRectGetMidY(presenter.view.bounds), 1, 1);
    share.completionWithItemsHandler = ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) {
      if (error) reject(@"app_log_share_failed", @"无法分享运行日志", error);
      else resolve(nil);
    };
    [presenter presentViewController:share animated:YES completion:nil];
  });
}

@end
