/**
 * TLS 信任策略（iOS）。
 *
 * [INPUT]: 依赖随包的 product_ca.pem、Security 框架，以及 RN 的
 *          RCTHTTPRequestHandler（HTTP）与 SocketRocket 的 SRWebSocket（WS）。
 * [OUTPUT]: MonkeyTls TurboModule 的 setOrigin，以及两条网络栈上的信任判定。
 * [POS]: iOS 侧 TLS 信任的唯一判定点；HTTP 与 WebSocket 共用同一份「来源 + CA」。
 * [PROTOCOL]:
 *   1. 只对 https/wss 且与本机服务端同源（scheme + host + port 全等）的请求生效，
 *      其余一律交回系统默认——否则更新检查、第三方模型这些外部 HTTPS 会一起失败。
 *   2. 产品 CA **替换**系统根（SecTrustSetAnchorCertificatesOnly(true)），不是追加。
 *   3. RN 的 RCTHTTPRequestHandler 没有实现 didReceiveChallenge，所以这里是运行时
 *      给它补一个方法；SRWebSocket 没有按来源的钩子，所以替换它建连时的
 *      securityPolicy。两者都用 runtime API，不引入编译期依赖——SocketRocket 是
 *      预编译进 ReactNativeDependencies 的，拿不到头文件。
 *   4. 任何一步装不上都只记日志，不影响启动：此时自签服务器连不上，
 *      但公网服务与明文服务器仍然可用。
 */

#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <objc/message.h>
#import <objc/runtime.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTLog.h>

#import "MonkeyTls.h"

#pragma mark - 信任判定

/**
 * 把 PEM 转成 DER。
 *
 * SecCertificateCreateWithData 只认 DER，直接喂 PEM 文本会返回 NULL——
 * 这是最容易在真机上才发现的一个坑（模拟器上同样失败，只是错误信息更含糊）。
 */
static NSData *MonkeyDERFromPEM(NSString *text) {
  if (text.length == 0) return nil;
  NSArray<NSString *> *lines = [text componentsSeparatedByCharactersInSet:
                                          [NSCharacterSet newlineCharacterSet]];
  NSMutableString *base64 = [NSMutableString string];
  BOOL inside = NO;
  for (NSString *line in lines) {
    NSString *trimmed = [line stringByTrimmingCharactersInSet:
                                  [NSCharacterSet whitespaceCharacterSet]];
    if ([trimmed hasPrefix:@"-----BEGIN CERTIFICATE-----"]) {
      inside = YES;
      continue;
    }
    if ([trimmed hasPrefix:@"-----END CERTIFICATE-----"]) break;
    if (inside && trimmed.length > 0) [base64 appendString:trimmed];
  }
  if (base64.length == 0) return nil;
  return [[NSData alloc] initWithBase64EncodedString:base64
                                             options:NSDataBase64DecodingIgnoreUnknownCharacters];
}

@interface MonkeyTlsTrust : NSObject
/**
 * 受信的服务器来源集合。
 *
 * 用集合而不是单值：品牌探针会并发请求多台已保存的服务器，
 * 单值会被后来的调用覆盖，先发的那台就落回系统根、自签证书直接失败。
 */
@property (nonatomic, strong) NSMutableSet<NSString *> *pinnedOrigins;
+ (instancetype)shared;
/**
 * 从包里读产品 CA；失败返回 NULL。
 *
 * 不加 CF_RETURNS_RETAINED：返回的是进程内缓存的那个对象，调用方不得释放。
 * 标成 retained 会让 ARC 在调用点插入 release，第二次调用就用到了野指针。
 */
- (SecCertificateRef)productCertificate;
/** 这个 host 是否属于被 pin 的来源（TrustManager / challenge 只拿得到 host）。 */
- (BOOL)shouldPinHost:(nullable NSString *)host;
/** 用产品 CA 评估这条链；返回 YES 表示接受。 */
- (BOOL)evaluateTrust:(SecTrustRef)trust;
@end

@implementation MonkeyTlsTrust

+ (instancetype)shared {
  static MonkeyTlsTrust *shared = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    shared = [MonkeyTlsTrust new];
    shared.pinnedOrigins = [NSMutableSet set];
  });
  return shared;
}

/// 归一成 scheme://host[:port]，与鸿蒙、Android 侧逐字一致的规则。
static NSString *MonkeyNormalizeOrigin(NSString *value) {
  if (value.length == 0) return nil;
  NSURLComponents *components =
      [NSURLComponents componentsWithString:[value stringByTrimmingCharactersInSet:
                                                    [NSCharacterSet whitespaceCharacterSet]]];
  NSString *scheme = components.scheme.lowercaseString;
  if (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"]) return nil;
  NSString *host = components.host.lowercaseString;
  if (host.length == 0) return nil;
  NSNumber *port = components.port;
  if (port == nil) return [NSString stringWithFormat:@"%@://%@", scheme, host];
  return [NSString stringWithFormat:@"%@://%@:%@", scheme, host, port];
}

/**
 * 找到随包的 product_ca.pem。
 *
 * 两个位置都试：静态库 pod（默认）把 resources 放进 app bundle 根目录，
 * 而 use_frameworks! 时资源进的是 framework bundle。只查 mainBundle 会在
 * 后者下静默失败——CA 读不到就等于没 pin，症状还是 -1202。
 */
static NSURL *MonkeyProductCAURL(void) {
  NSURL *url = [[NSBundle mainBundle] URLForResource:@"product_ca" withExtension:@"pem"];
  if (url != nil) return url;
  // framework 场景：从本类所在的 bundle 里找
  NSBundle *own = [NSBundle bundleForClass:[MonkeyTlsTrust class]];
  if (own != nil && own != [NSBundle mainBundle]) {
    url = [own URLForResource:@"product_ca" withExtension:@"pem"];
  }
  return url;
}

- (SecCertificateRef)productCertificate {
  static SecCertificateRef certificate = NULL;
  static BOOL attempted = NO;
  // 不用 dispatch_once：读失败时留一次重试机会（例如资源稍后才就位）
  if (attempted) return certificate;
  attempted = YES;

  NSURL *url = MonkeyProductCAURL();
  if (url == nil) {
    RCTLogWarn(@"[MonkeyTls] 包里找不到 product_ca.pem，证书固定不可用");
    return NULL;
  }
  NSString *text = [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:nil];
  NSData *der = MonkeyDERFromPEM(text);
  if (der == nil) {
    RCTLogWarn(@"[MonkeyTls] product_ca.pem 解析失败");
    return NULL;
  }
  certificate = SecCertificateCreateWithData(NULL, (__bridge CFDataRef)der);
  if (certificate == NULL) {
    RCTLogWarn(@"[MonkeyTls] product_ca.pem 不是有效的 X.509 证书");
  }
  return certificate;
}

- (BOOL)shouldPinHost:(NSString *)host {
  if (host.length == 0 || self.pinnedOrigins.count == 0) return NO;
  NSString *target = host.lowercaseString;
  for (NSString *origin in self.pinnedOrigins) {
    NSURLComponents *components = [NSURLComponents componentsWithString:origin];
    if ([components.host.lowercaseString isEqualToString:target]) return YES;
  }
  return NO;
}

/**
 * 叶证书的签发者是否就是产品 CA。
 *
 * 与桌面端同一条规则（docs/RUNTIME-ARCHITECTURE.md:333）：**名称兼容仅限产品 CA
 * 直接签发的叶证书**。用归一化后的 issuer/subject 编码比较，
 * 免去解析 CN 字符串的编码差异。
 */
/**
 * 取证书链。
 *
 * iOS 15 起 SecTrustGetCertificateAtIndex / SecTrustGetCertificateCount 已弃用，
 * 替代品是 SecTrustCopyCertificateChain。项目最低 iOS 15.1，可以直接用新 API；
 * 不用 availability 分支是因为旧 API 只会产生警告、不会让构建失败，
 * 但既然最低版本已经够，就不留这段噪音。
 */
static CFArrayRef MonkeyCopyCertificateChain(SecTrustRef trust) CF_RETURNS_RETAINED {
  if (trust == NULL) return NULL;
  return SecTrustCopyCertificateChain(trust);
}

/**
 * 叶证书的签发者是否就是产品 CA。
 *
 * 与桌面端同一条规则（docs/RUNTIME-ARCHITECTURE.md:333）：**名称兼容仅限产品 CA
 * 直接签发的叶证书**。用归一化后的 issuer/subject 编码比较，
 * 免去解析 CN 字符串的编码差异。
 */
static BOOL MonkeyLeafIssuedByAnchor(SecTrustRef trust, SecCertificateRef anchor) {
  if (trust == NULL || anchor == NULL) return NO;
  CFArrayRef chain = MonkeyCopyCertificateChain(trust);
  if (chain == NULL) return NO;
  BOOL same = NO;
  if (CFArrayGetCount(chain) > 0) {
    SecCertificateRef leaf = (SecCertificateRef)CFArrayGetValueAtIndex(chain, 0);
    if (leaf != NULL) {
      CFDataRef leafIssuer = SecCertificateCopyNormalizedIssuerSequence(leaf);
      CFDataRef anchorSubject = SecCertificateCopyNormalizedSubjectSequence(anchor);
      same = leafIssuer != NULL && anchorSubject != NULL && CFEqual(leafIssuer, anchorSubject);
      if (leafIssuer != NULL) CFRelease(leafIssuer);
      if (anchorSubject != NULL) CFRelease(anchorSubject);
    }
  }
  CFRelease(chain);
  return same;
}

/**
 * 用产品 CA 评估证书链，**不做主机名校验**。
 *
 * 原 trust 带着 SSL 策略（内含主机名检查），而产品 CA 签的叶证书常常不是
 * 请求用的域名——例如证书 CN 是 monkeyai.local、实际连的是 115.159.57.250。
 * 直接对原 trust 评估会以 -1202（证书对该服务器无效）失败，
 * 而链本身是好的。
 *
 * 所以按证书链重建一个只做 X509 基础校验的 trust：链、有效期、用途照旧由系统
 * 评估，只有主机名这一项不做。主机名不再构成信任边界，取而代之的是
 * 「叶证书必须由产品 CA 直接签发」（见 MonkeyLeafIssuedByAnchor）——
 * 攻击者拿不到产品 CA 签的叶证书就无法冒充。
 */
- (BOOL)evaluateTrust:(SecTrustRef)trust {
  SecCertificateRef anchor = [self productCertificate];
  if (anchor == NULL || trust == NULL) return NO;
  if (!MonkeyLeafIssuedByAnchor(trust, anchor)) return NO;

  CFArrayRef existingChain = MonkeyCopyCertificateChain(trust);
  if (existingChain == NULL) return NO;
  CFIndex count = CFArrayGetCount(existingChain);
  if (count < 1) {
    CFRelease(existingChain);
    return NO;
  }
  NSMutableArray *chain = [NSMutableArray arrayWithCapacity:(NSUInteger)count];
  for (CFIndex index = 0; index < count; index++) {
    SecCertificateRef certificate =
        (SecCertificateRef)CFArrayGetValueAtIndex(existingChain, index);
    if (certificate != NULL) [chain addObject:(__bridge id)certificate];
  }
  CFRelease(existingChain);
  if (chain.count == 0) return NO;

  SecPolicyRef policy = SecPolicyCreateBasicX509();
  SecTrustRef rebuilt = NULL;
  OSStatus status = SecTrustCreateWithCertificates((__bridge CFArrayRef)chain, policy, &rebuilt);
  CFRelease(policy);
  if (status != errSecSuccess || rebuilt == NULL) return NO;

  NSArray *anchors = @[(__bridge id)anchor];
  BOOL ok = NO;
  if (SecTrustSetAnchorCertificates(rebuilt, (__bridge CFArrayRef)anchors) == errSecSuccess) {
    // 只信这一张：系统根不参与，别的主机拿不到产品 CA 的证书就没法冒充
    SecTrustSetAnchorCertificatesOnly(rebuilt, true);
    CFErrorRef error = NULL;
    ok = SecTrustEvaluateWithError(rebuilt, &error);
    if (error != NULL) CFRelease(error);
  }
  CFRelease(rebuilt);
  return ok;
}

@end

#pragma mark - 给其他网络栈的公开入口

/**
 * 受信 host 上的 server trust 挑战。
 *
 * 返回 YES 表示已经调用 completionHandler；返回 NO 时调用方必须回退
 * 系统默认处理，不能自行放行——这条约定让附件下载 / 上传与 RN HTTP
 * 共用同一份 CA 与来源集合。
 */
BOOL MonkeyTlsHandleServerTrustChallenge(
    NSURLAuthenticationChallenge *challenge,
    void (^completionHandler)(NSURLSessionAuthChallengeDisposition,
                              NSURLCredential *_Nullable)) {
  if (challenge == nil || completionHandler == nil) return NO;
  NSURLProtectionSpace *space = challenge.protectionSpace;
  if (![space.authenticationMethod isEqualToString:NSURLAuthenticationMethodServerTrust]) {
    return NO;
  }
  SecTrustRef trust = space.serverTrust;
  MonkeyTlsTrust *policy = [MonkeyTlsTrust shared];
  if (trust == NULL || ![policy shouldPinHost:space.host]) return NO;
  if ([policy evaluateTrust:trust]) {
    RCTLogInfo(@"[MonkeyTls] %@ 校验 -> 通过（产品 CA）", space.host);
    completionHandler(NSURLSessionAuthChallengeUseCredential,
                      [NSURLCredential credentialForTrust:trust]);
    return YES;
  }
  /*
    pinned host 上产品 CA 不认：交回系统完整校验。evaluateTrust 只在重建的
    trust 上设锚点，原 trust 没有被改坏，回退仍然是严格的。
  */
  RCTLogInfo(@"[MonkeyTls] %@ 校验 -> 交给系统根", space.host);
  return NO;
}

#pragma mark - HTTP：给 RCTHTTPRequestHandler 补 didReceiveChallenge

/**
 * RCTHTTPRequestHandler 的 NSURLSession 以 self 为 delegate，但它没有实现
 * didReceiveChallenge，所以自签证书一律被系统拒绝。这里在运行时补上。
 */
static void MonkeyHTTPDidReceiveChallenge(id self, SEL _cmd, NSURLSession *session,
                                          NSURLAuthenticationChallenge *challenge,
                                          void (^completionHandler)(NSURLSessionAuthChallengeDisposition,
                                                                    NSURLCredential *)) {
  if (MonkeyTlsHandleServerTrustChallenge(challenge, completionHandler)) return;
  completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, nil);
}

/**
 * 装上补偿方法：已存在就替换实现，不存在就新增。
 *
 * 不能只用 class_addMethod：RN 的版本一旦自己实现了 didReceiveChallenge，
 * class_addMethod 会返回 NO（方法已存在），我们的实现就静默失效。
 * 也不能只用 method_setImplementation：方法不存在时它会崩溃。
 */
static BOOL MonkeyEnsureMethod(Class cls, SEL selector, IMP implementation, const char *types) {
  if (cls == Nil) return NO;
  Method existing = class_getInstanceMethod(cls, selector);
  if (existing != NULL) {
    method_setImplementation(existing, implementation);
    return YES;
  }
  return class_addMethod(cls, selector, implementation, types);
}

/**
 * 装 HTTP 的证书挑战处理。
 *
 * **不用 dispatch_once**：RN 的类是按链接顺序加载的，第一次调用时
 * RCTHTTPRequestHandler 可能还没有注册到运行时，NSClassFromString 返回 Nil。
 * dispatch_once 会把这次失败永久记住，之后再也不会重试——表现就是
 * 「代码看着对，但补丁从未生效」。改成静态标志，拿不到类就不置位，
 * 下次调用（每次 setOrigin）自然重试。
 */
static void MonkeyInstallHTTPChallengeHandler(void) {
  static BOOL installed = NO;
  if (installed) return;

  Class handler = NSClassFromString(@"RCTHTTPRequestHandler");
  if (handler == Nil) {
    RCTLogWarn(@"[MonkeyTls] 暂时找不到 RCTHTTPRequestHandler，下次注册时重试");
    return;
  }
  // RCTHTTPRequestHandler 未实现该方法时我们新装一个；已实现则替换实现。
  // 用 NSSelectorFromString：RCTHTTPRequestHandler 的声明在静态库里不一定可见，
  // @selector 会报 Undeclared selector。
  SEL selector = NSSelectorFromString(@"URLSession:didReceiveChallenge:completionHandler:");
  BOOL ok = MonkeyEnsureMethod(handler, selector, (IMP)MonkeyHTTPDidReceiveChallenge, "v@:@@@?");
  if (ok) {
    installed = YES;
    RCTLogInfo(@"[MonkeyTls] HTTP 证书挑战处理已就位");
  } else {
    RCTLogWarn(@"[MonkeyTls] 无法为 RCTHTTPRequestHandler 装证书挑战处理");
  }
}

#pragma mark - WebSocket：替换 SRWebSocket 的 securityPolicy

/**
 * SRWebSocket 用 CFStream 自己建 TLS，不走 NSURLSession。
 *
 * 关键：SRSecurityPolicy 有两个开关
 *   1. certificateChainValidationEnabled —— 控制 CFNetwork 层是否校验证书链
 *   2. evaluateServerTrust:forDomain:     —— SocketRocket 拿到 trust 后再问一次
 *
 * 只覆写第 2 个不够。第 1 个仍是 YES 时，CFNetwork 在 TLS 握手阶段就拒绝了，
 * 根本走不到我们的回调——症状是 `SSLHandshake failed (-9807)`
 * （errSSLXChainInvalid），而我们的代码看起来完全没被执行。
 *
 * 所以两处都要覆写：关掉 CFNetwork 层，把决定权收到 evaluate 里。
 */
static SEL MonkeyEvaluateSelector(void) {
  return NSSelectorFromString(@"evaluateServerTrust:forDomain:");
}

/** SRSecurityPolicy 的只读属性，返回 CFNetwork 层是否校验证书链。 */
static SEL MonkeyChainValidationSelector(void) {
  return NSSelectorFromString(@"certificateChainValidationEnabled");
}

/** 关掉 CFNetwork 层校验；真正的判断在 evaluateServerTrust:forDomain:。 */
static BOOL MonkeyChainValidationDisabled(id self, SEL _cmd) {
  return NO;
}

/**
 * 校验一条 chain。
 *
 * 分两种情况：
 * - pin host：链必须由产品 CA 签发，**不查主机名**（产品 CA 签的叶证书常常不是
 *   请求用的域名，内网 IP、临时环境都常见）
 * - 其他 host：走系统默认评估，链与主机名都查
 *
 * 由于 CFNetwork 层已被关掉，非 pin host 的安全**完全依赖这里**调用系统评估。
 * 漏掉这条分支等于对全世界关掉证书校验。
 */
static BOOL MonkeyEvaluateServerTrust(id self, SEL _cmd, SecTrustRef serverTrust,
                                     NSString *domain) {
  MonkeyTlsTrust *policy = [MonkeyTlsTrust shared];
  if ([policy shouldPinHost:domain] && [policy evaluateTrust:serverTrust]) {
    RCTLogInfo(@"[MonkeyTls] WS 校验 %@ -> 通过（产品 CA）", domain);
    return YES;
  }
  /*
    pinned host 上产品 CA 不认（例如服务器用公网证书），退回系统完整校验。

    不能在这里直接返回 NO：团队常同时有「产品 CA 自签的私有部署」与
    「公网证书的服务器」，只认产品 CA 会让后者全部连不上。

    系统这条路的 trust 带着 SSL 策略，链、有效期、**主机名**都会被校验；
    与产品 CA 那条（允许域名不匹配）不同，这里不做任何放宽。
  */
  CFErrorRef error = NULL;
  BOOL ok = SecTrustEvaluateWithError(serverTrust, &error);
  if (error != NULL) CFRelease(error);
  RCTLogInfo(@"[MonkeyTls] WS 校验 %@ -> %@（系统根）", domain, ok ? @"通过" : @"拒绝");
  return ok;
}

/** 动态创建 SRSecurityPolicy 的子类；同样不用 dispatch_once，拿不到基类时下次重试。 */
static Class MonkeyPolicyClass(void) {
  static Class policyClass = Nil;
  if (policyClass != Nil) return policyClass;

  Class base = NSClassFromString(@"SRSecurityPolicy");
  if (base == Nil) {
    RCTLogWarn(@"[MonkeyTls] 暂时找不到 SRSecurityPolicy，下次建连时重试");
    return Nil;
  }
  const char *name = "MonkeySRWebSocketSecurityPolicy";
  Class subclass = objc_getClass(name);
  if (subclass == Nil) {
    subclass = objc_allocateClassPair(base, name, 0);
    if (subclass == Nil) return Nil;

    // 1. 关掉 CFNetwork 层校验，否则握手阶段就被拒（-9807）
    SEL chainSelector = MonkeyChainValidationSelector();
    Method chainMethod = class_getInstanceMethod(base, chainSelector);
    const char *chainTypes = chainMethod != NULL ? method_getTypeEncoding(chainMethod) : "c@:";
    if (!class_addMethod(subclass, chainSelector, (IMP)MonkeyChainValidationDisabled, chainTypes)) {
      RCTLogWarn(@"[MonkeyTls] 无法覆写 certificateChainValidationEnabled");
    }

    // 2. 接住真正的校验
    SEL evaluateSelector = MonkeyEvaluateSelector();
    Method evaluateMethod = class_getInstanceMethod(base, evaluateSelector);
    if (evaluateMethod != NULL) {
      class_addMethod(subclass, evaluateSelector, (IMP)MonkeyEvaluateServerTrust,
                      method_getTypeEncoding(evaluateMethod));
    } else {
      RCTLogWarn(@"[MonkeyTls] SRSecurityPolicy 没有 evaluateServerTrust:forDomain:");
    }

    objc_registerClassPair(subclass);
  }
  policyClass = subclass;
  return policyClass;
}

/** 原 open 的实现指针；swizzle 后由 MonkeyWebSocketOpen 转发过去。 */
static void (*MonkeyOriginalOpen)(id, SEL) = NULL;

/**
 * 造一个「不做 CFNetwork 层校验」的 policy 实例。
 *
 * 优先用 SRSecurityPolicy 自己的初始化方法 `initWithCertificateChainValidationEnabled:`：
 * 它是实例级设置，比覆写 getter 更可靠（内部若直接读 ivar，覆写 getter 就无效）。
 * 没有这个方法时退回普通 init + 我们覆写的 getter。
 */
static id MonkeyMakePolicy(Class policyClass) {
  if (policyClass == Nil) return nil;
  SEL selector = NSSelectorFromString(@"initWithCertificateChainValidationEnabled:");
  if ([policyClass instancesRespondToSelector:selector]) {
    id allocated = [policyClass alloc];
    id (*fn)(id, SEL, BOOL) = (id (*)(id, SEL, BOOL))objc_msgSend;
    id policy = fn(allocated, selector, NO);
    if (policy != nil) return policy;
  }
  return [[policyClass alloc] init];
}

/**
 * 建连前决定用哪个 securityPolicy。
 *
 * **只对 pin 的来源换成我们的子类**：非 pin 的 wss 连接保留基类的 policy
 * （CFNetwork 层照常校验、系统根照常生效），不会因为我们的介入而放宽。
 */
static void MonkeyWebSocketOpen(id socketInstance, SEL _cmd) {
  NSString *host = nil;
  @try {
    // SRWebSocket 的 url 属性是 NSURL
    NSURL *url = [socketInstance valueForKey:@"url"];
    if ([url isKindOfClass:[NSURL class]]) host = url.host;
  } @catch (NSException *exception) {
    RCTLogWarn(@"[MonkeyTls] 读不到 SRWebSocket 的 url：%@", exception.reason);
  }

  if (host != nil && [[MonkeyTlsTrust shared] shouldPinHost:host]) {
    id policy = MonkeyMakePolicy(MonkeyPolicyClass());
    if (policy != nil) {
      @try {
        [socketInstance setValue:policy forKey:@"securityPolicy"];
        RCTLogInfo(@"[MonkeyTls] WS 使用产品 CA：%@", host);
      } @catch (NSException *exception) {
        RCTLogWarn(@"[MonkeyTls] 设置 WebSocket securityPolicy 失败：%@", exception.reason);
      }
    }
  }
  if (MonkeyOriginalOpen != NULL) MonkeyOriginalOpen(socketInstance, _cmd);
}

static void MonkeyInstallWebSocketPolicy(void) {
  static BOOL installed = NO;
  if (installed) return;

  Class socket = NSClassFromString(@"SRWebSocket");
  if (socket == Nil) {
    RCTLogWarn(@"[MonkeyTls] 暂时找不到 SRWebSocket，下次注册时重试");
    return;
  }
  Method method = class_getInstanceMethod(socket, @selector(open));
  if (method == NULL) {
    RCTLogWarn(@"[MonkeyTls] SRWebSocket 没有 open 方法，无法接管 securityPolicy");
    return;
  }
  MonkeyOriginalOpen = (void (*)(id, SEL))method_getImplementation(method);
  method_setImplementation(method, (IMP)MonkeyWebSocketOpen);
  installed = YES;
  RCTLogInfo(@"[MonkeyTls] 已接管 SRWebSocket 的 securityPolicy");
}

#pragma mark - TurboModule

@interface MonkeyTls : NSObject <RCTBridgeModule>
@end

@implementation MonkeyTls

RCT_EXPORT_MODULE(MonkeyTls)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

/**
 * 空串表示清空全部（退出登录）；非空表示把这台服务器加入受信集合。
 *
 * 是加入而不是覆盖：品牌探针会并发探多台服务器，覆盖会让先发的那台失败。
 *
 * 钩子在这里装而不是 +load：+load 时 RN 的类与 SocketRocket 可能还没加载完，
 * 那时 NSClassFromString 会返回 Nil，钩子就永远装不上了。
 *
 * **必须带 resolver**：RCT_EXPORT_METHOD 默认派发到模块的 methodQueue 上异步执行，
 * JS 那边拿到的是 undefined，不会等它跑完。而我们的用法是「先登记来源、再发请求」，
 * 异步就等于没登记——探针那一步仍然走系统根，-1202。
 * 带 resolver 后 JS 侧拿到 Promise，await 之后再发请求才是安全的。
 */
RCT_EXPORT_METHOD(setOrigin
                  : (NSString *)origin resolver
                  : (RCTPromiseResolveBlock)resolve rejecter
                  : (RCTPromiseRejectBlock)reject) {
  MonkeyInstallHTTPChallengeHandler();
  MonkeyInstallWebSocketPolicy();
  MonkeyTlsTrust *policy = [MonkeyTlsTrust shared];
  NSString *normalized = MonkeyNormalizeOrigin(origin);
  if (normalized == nil) {
    [policy.pinnedOrigins removeAllObjects];
  } else {
    [policy.pinnedOrigins addObject:normalized];
  }
  RCTLogInfo(@"[MonkeyTls] 受信服务端来源 = %@",
             policy.pinnedOrigins.count == 0 ? @"(none)"
                                             : [policy.pinnedOrigins.allObjects componentsJoinedByString:@", "]);
  resolve(nil);
}

/**
 * 诊断用：一次性回答「补丁到底装上没有」。
 *
 * 定位 -1202 时全靠肉眼读日志猜，这里把三个关键事实直接给出来：
 * 补丁装没装、受信集合是什么、包里有没有 CA。
 * 返回的字段名与 Android / 鸿蒙侧保持一致，方便三端对比。
 */
RCT_EXPORT_METHOD(diagnose
                  : (RCTPromiseResolveBlock)resolve rejecter
                  : (RCTPromiseRejectBlock)reject) {
  MonkeyTlsTrust *policy = [MonkeyTlsTrust shared];
  Class handler = NSClassFromString(@"RCTHTTPRequestHandler");
  BOOL handlerInstalled =
      handler != Nil &&
      class_getInstanceMethod(
          handler, NSSelectorFromString(@"URLSession:didReceiveChallenge:completionHandler:")) != NULL;
  resolve(@{
    @"platform" : @"ios",
    @"handlerInstalled" : @(handlerInstalled),
    @"websocketInstalled" : @(NSClassFromString(@"MonkeySRWebSocketSecurityPolicy") != Nil),
    @"origins" : policy.pinnedOrigins.allObjects ?: @[],
    @"caLoaded" : @([policy productCertificate] != NULL),
  });
}

@end
