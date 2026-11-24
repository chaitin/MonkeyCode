//
//  MonkeyFileTransferTls.h
//
//  [INPUT]: 依赖 MonkeyTls 的 server trust 判定。
//  [OUTPUT]: 给 Swift 的 URLSession delegate 提供一个 ObjC 入口。
//  [POS]: MonkeyFileTransfer 与 MonkeyTls 之间的桥；Swift 不直接碰 Security API。
//  [PROTOCOL]: 返回 YES 表示已经调用 completionHandler；NO 时调用方必须回退默认处理。
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface MonkeyFileTransferTls : NSObject

+ (BOOL)handleChallenge:(NSURLAuthenticationChallenge *)challenge
      completionHandler:
          (void (^)(NSURLSessionAuthChallengeDisposition disposition,
                    NSURLCredential *_Nullable credential))completionHandler;

@end

NS_ASSUME_NONNULL_END
