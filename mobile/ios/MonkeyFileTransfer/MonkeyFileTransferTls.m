//
//  MonkeyFileTransferTls.m
//
//  [INPUT]: 依赖 MonkeyTls 的公开判定函数。
//  [OUTPUT]: 把认证挑战原样交给 MonkeyTls，并回传是否已处理。
//  [POS]: Swift 下载 / 上传 delegate 与 TLS 策略之间的最小桥。
//  [PROTOCOL]: 不在这里复制 CA 解析或来源匹配逻辑；策略只存在 MonkeyTls 一处。
//

#import "MonkeyFileTransferTls.h"

#import <MonkeyTls/MonkeyTls.h>

@implementation MonkeyFileTransferTls

+ (BOOL)handleChallenge:(NSURLAuthenticationChallenge *)challenge
      completionHandler:
          (void (^)(NSURLSessionAuthChallengeDisposition disposition,
                    NSURLCredential *_Nullable credential))completionHandler {
  return MonkeyTlsHandleServerTrustChallenge(challenge, completionHandler);
}

@end
