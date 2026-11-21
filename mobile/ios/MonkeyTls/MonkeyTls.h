//
//  MonkeyTls.h
//
//  [INPUT]: 依赖 Foundation 的 URL 认证挑战类型。
//  [OUTPUT]: 暴露 MonkeyTlsHandleServerTrustChallenge，供其他原生网络栈
//            （附件下载 / 上传）复用同一套「受信来源 + 产品 CA」判定。
//  [POS]: MonkeyTls 的唯一公开入口；业务原生模块不自己解析或比较 CA。
//  [PROTOCOL]: 只处理 serverTrust。不在受信来源、或产品 CA 不认时返回 NO，
//              调用方必须回退到系统默认处理（链 + 有效期 + 主机名）。
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

#ifdef __cplusplus
extern "C" {
#endif

FOUNDATION_EXPORT BOOL MonkeyTlsHandleServerTrustChallenge(
    NSURLAuthenticationChallenge *challenge,
    void (^completionHandler)(NSURLSessionAuthChallengeDisposition disposition,
                              NSURLCredential *_Nullable credential));

#ifdef __cplusplus
}
#endif

NS_ASSUME_NONNULL_END
