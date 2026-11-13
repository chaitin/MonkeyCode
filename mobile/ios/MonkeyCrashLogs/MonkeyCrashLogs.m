#import "MonkeyCrashLogs.h"
#import <MonkeyAppLogs/MonkeyAppLogs.h>
#import <MetricKit/MetricKit.h>
#import <UIKit/UIKit.h>
#import <React/RCTUtils.h>
#import <zlib.h>

static NSUncaughtExceptionHandler *previousExceptionHandler;
static dispatch_queue_t archiveQueue;
static const NSUInteger archiveLimit = 10;

static NSURL *ArchiveDirectory(void) {
  NSURL *root = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *url = [root URLByAppendingPathComponent:@"CrashLogs" isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:url withIntermediateDirectories:YES attributes:nil error:nil];
  [url setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
  return url;
}

static NSArray<NSURL *> *Files(NSString *extension) {
  NSArray *files = [NSFileManager.defaultManager contentsOfDirectoryAtURL:ArchiveDirectory()
    includingPropertiesForKeys:nil options:NSDirectoryEnumerationSkipsHiddenFiles error:nil] ?: @[];
  NSPredicate *filter = [NSPredicate predicateWithBlock:^BOOL(NSURL *url, NSDictionary *bindings) {
    return [url.pathExtension isEqualToString:extension];
  }];
  // 文件名以毫秒时间开头，固定 13 位，按字典序降序即采集时间降序。
  return [[files filteredArrayUsingPredicate:filter] sortedArrayUsingComparator:^NSComparisonResult(NSURL *a, NSURL *b) {
    return [b.lastPathComponent compare:a.lastPathComponent];
  }];
}

static void Trim(NSString *extension) {
  NSArray *files = Files(extension);
  for (NSUInteger i = archiveLimit; i < files.count; i++) {
    [NSFileManager.defaultManager removeItemAtURL:files[i] error:nil];
  }
}

static BOOL Capture(NSString *kind, id diagnostic) {
  @synchronized (MonkeyCrashLogs.class) {
    NSDictionary *report = @{
      @"schemaVersion": @1, @"platform": @"ios", @"kind": kind,
      @"timestamp": @((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
      @"version": [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"",
      @"build": [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"",
      @"osVersion": UIDevice.currentDevice.systemVersion,
      @"diagnostic": diagnostic ?: @{}
    };
    NSData *data = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    if (!data || data.length > 1024 * 1024) return NO;
    NSString *name = [NSString stringWithFormat:@"crash-%013lld-%@.json",
      (long long)(NSDate.date.timeIntervalSince1970 * 1000), NSUUID.UUID.UUIDString];
    BOOL saved = [data writeToURL:[ArchiveDirectory() URLByAppendingPathComponent:name]
      options:NSDataWritingAtomic error:nil];
    if (saved) Trim(@"json");
    return saved;
  }
}

static void HandleException(NSException *exception) {
  @try {
    // 不记录 reason/userInfo，避免异常正文夹带业务数据。
    Capture(@"ios-exception", @{@"type": exception.name, @"stack": exception.callStackSymbols ?: @[]});
    // 运行日志里也留一条：崩溃 ZIP 只说明「崩了」，时间线要找前因
    [MonkeyAppLogs emit:@"app.crash" level:@"error" fields:@{
      @"kind": @"ios-exception",
      @"fatal": @YES,
      @"type": exception.name ?: @"unknown",
    }];
  } @catch (NSException *ignored) {
  }
  if (previousExceptionHandler) previousExceptionHandler(exception);
}

// 单文件、未压缩的标准 ZIP：无需引入第三方库，CRC32 来自系统 zlib。
static void Append16(NSMutableData *data, uint16_t value) {
  value = CFSwapInt16HostToLittle(value); [data appendBytes:&value length:2];
}
static void Append32(NSMutableData *data, uint32_t value) {
  value = CFSwapInt32HostToLittle(value); [data appendBytes:&value length:4];
}
static NSData *ZipReport(NSData *report) {
  NSData *name = [@"report.json" dataUsingEncoding:NSUTF8StringEncoding];
  uint32_t crc = (uint32_t)crc32(0, report.bytes, (uInt)report.length);
  NSMutableData *zip = [NSMutableData data];
  Append32(zip, 0x04034b50); Append16(zip, 20); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 0); Append16(zip, 33); Append32(zip, crc);
  Append32(zip, (uint32_t)report.length); Append32(zip, (uint32_t)report.length);
  Append16(zip, (uint16_t)name.length); Append16(zip, 0);
  [zip appendData:name]; [zip appendData:report];
  uint32_t offset = (uint32_t)zip.length;
  Append32(zip, 0x02014b50); Append16(zip, 20); Append16(zip, 20);
  Append16(zip, 0); Append16(zip, 0); Append16(zip, 0); Append16(zip, 33);
  Append32(zip, crc); Append32(zip, (uint32_t)report.length); Append32(zip, (uint32_t)report.length);
  Append16(zip, (uint16_t)name.length); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 0); Append16(zip, 0); Append32(zip, 0); Append32(zip, 0); [zip appendData:name];
  uint32_t size = (uint32_t)zip.length - offset;
  Append32(zip, 0x06054b50); Append16(zip, 0); Append16(zip, 0);
  Append16(zip, 1); Append16(zip, 1); Append32(zip, size); Append32(zip, offset); Append16(zip, 0);
  return zip;
}

static NSArray<NSDictionary *> *Collect(NSError **error) {
  @synchronized (MonkeyCrashLogs.class) {
    for (NSURL *pending in Files(@"json")) {
      NSData *data = [NSData dataWithContentsOfURL:pending options:0 error:error];
      if (!data) return nil;
      NSURL *target = [[pending URLByDeletingPathExtension] URLByAppendingPathExtension:@"zip"];
      if (![ZipReport(data) writeToURL:target options:NSDataWritingAtomic error:error]) return nil;
      [NSFileManager.defaultManager removeItemAtURL:pending error:nil];
    }
    Trim(@"zip");
    NSMutableArray *result = [NSMutableArray array];
    for (NSURL *url in Files(@"zip")) {
      NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:error];
      if (!attributes) return nil;
      NSArray *parts = [url.lastPathComponent componentsSeparatedByString:@"-"];
      [result addObject:@{@"name": url.lastPathComponent, @"size": attributes[NSFileSize],
        @"timestamp": @([parts[1] doubleValue])}];
    }
    return result;
  }
}

@interface CrashDiagnosticSubscriber : NSObject <MXMetricManagerSubscriber>
@end
@implementation CrashDiagnosticSubscriber
- (void)didReceiveDiagnosticPayloads:(NSArray<MXDiagnosticPayload *> *)payloads {
  dispatch_async(archiveQueue, ^{
    for (MXDiagnosticPayload *payload in payloads) {
      // 按诊断事件拆包；不重复保存整份 payload，避免无关指标与同一事件重复。
      NSArray *groups = @[payload.crashDiagnostics ?: @[], payload.hangDiagnostics ?: @[]];
      for (NSArray *group in groups) {
        for (MXDiagnostic *diagnostic in group) {
          id json = [NSJSONSerialization JSONObjectWithData:diagnostic.JSONRepresentation options:0 error:nil];
          if (json) {
            BOOL crash = [diagnostic isKindOfClass:MXCrashDiagnostic.class];
            Capture(crash ? @"ios-crash" : @"ios-hang", json);
            [MonkeyAppLogs emit:@"app.crash" level:@"error" fields:@{
              @"kind": crash ? @"ios-crash" : @"ios-hang",
              @"fatal": @YES,
              @"delayed": @YES,
            }];
          }
        }
      }
    }
    Collect(nil);
  });
}
@end

@implementation MonkeyCrashLogs
RCT_EXPORT_MODULE();
+ (BOOL)requiresMainQueueSetup { return NO; }
+ (void)start {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    archiveQueue = dispatch_queue_create("com.chaitin.monkeyai.crashlogs", DISPATCH_QUEUE_SERIAL);
    previousExceptionHandler = NSGetUncaughtExceptionHandler();
    NSSetUncaughtExceptionHandler(HandleException);
    static CrashDiagnosticSubscriber *subscriber;
    subscriber = [CrashDiagnosticSubscriber new];
    [MXMetricManager.sharedManager addSubscriber:subscriber];
    dispatch_async(archiveQueue, ^{ Collect(nil); });
  });
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(captureJS:(NSString *)stack fatal:(BOOL)fatal) {
  return @(Capture(fatal ? @"js-fatal" : @"js-error", [stack substringToIndex:MIN(stack.length, 200000)]));
}

RCT_REMAP_METHOD(list, listWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(archiveQueue, ^{
    NSError *error;
    NSArray *result = Collect(&error);
    if (result) resolve(result);
    else reject(@"crash_list_failed", @"无法读取崩溃日志", error);
  });
}

RCT_REMAP_METHOD(share, shareName:(NSString *)name resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSRegularExpression *pattern = [NSRegularExpression regularExpressionWithPattern:@"^crash-[0-9]+-[A-Fa-f0-9-]+\\.zip$" options:0 error:nil];
    NSURL *url = [ArchiveDirectory() URLByAppendingPathComponent:name];
    UIViewController *presenter = RCTPresentedViewController();
    if ([pattern numberOfMatchesInString:name options:0 range:NSMakeRange(0, name.length)] != 1 ||
        ![NSFileManager.defaultManager fileExistsAtPath:url.path] || !presenter) {
      reject(@"crash_share_failed", @"日志不存在或没有可用页面", nil); return;
    }
    UIActivityViewController *share = [[UIActivityViewController alloc] initWithActivityItems:@[url] applicationActivities:nil];
    // iPad 的系统分享框必须指定锚点，否则会抛原生异常。
    share.popoverPresentationController.sourceView = presenter.view;
    share.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(presenter.view.bounds), CGRectGetMidY(presenter.view.bounds), 1, 1);
    share.completionWithItemsHandler = ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) {
      if (error) reject(@"crash_share_failed", @"无法分享崩溃日志", error);
      else resolve(nil);
    };
    [presenter presentViewController:share animated:YES completion:nil];
  });
}
@end
