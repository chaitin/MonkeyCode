// Read-only device identity, shared by settings diagnostics and endpoint reporting.
// iOS can return a generic user-assigned name; retain the real hardware identifier
// in that case rather than inventing a marketing model or requesting entitlement.
// 同时提供包内 CFBundleVersion，更新服务不从营销版本推测实际安装版本码。
#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>
#import <sys/utsname.h>

@interface MonkeyDeviceInfo : NSObject <RCTBridgeModule>
@end

@implementation MonkeyDeviceInfo
RCT_EXPORT_MODULE(MonkeyDeviceInfo)

+ (BOOL)requiresMainQueueSetup { return YES; }

- (NSDictionary *)constantsToExport {
  UIDevice *device = UIDevice.currentDevice;
  NSDictionary<NSString *, NSString *> *environment = NSProcessInfo.processInfo.environment;
  struct utsname system;
  NSString *hardware = uname(&system) == 0 ? [NSString stringWithUTF8String:system.machine] : @"";
  NSString *model = environment[@"SIMULATOR_MODEL_IDENTIFIER"] ?: hardware;
  NSString *name = environment[@"SIMULATOR_DEVICE_NAME"] ?: device.name;
  if (name.length == 0 || [name isEqualToString:device.model]) {
    name = model.length > 0 ? [NSString stringWithFormat:@"%@ (%@)", device.model, model] : device.model;
  }
  return @{
    @"deviceName": name ?: @"iOS Device",
    @"model": model ?: @"",
    @"osVersion": device.systemVersion,
    @"systemName": device.systemName,
    @"arch": hardware ?: @"unknown",
    @"appVersionCode": [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"",
  };
}
@end
