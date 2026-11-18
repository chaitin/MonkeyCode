/**
 * [INPUT]: 依赖 RNOH 的 DefaultHttpClient 与同目录 PinnedTls。
 * [OUTPUT]: 受信来源跳过证书校验，其余请求照旧走系统根。
 * [POS]: 鸿蒙侧 HTTP 的 TLS 判定点；由 workers/RNOHWorker.ets 作为
 *        RNInstanceOptions.httpClient 注入，Networking TurboModule 的所有请求都经过它。
 * [PROTOCOL]:
 *   1. 受信 host 用 `remoteValidation = 'skip'`，**不做证书校验**。
 *      这是与 iOS / Android 的能力差异决定的，不是偷懒：
 *      - Android 把产品 CA 放进 KeyStore，由系统自己构建链（缺失的中间证书
 *        从本地锚点补齐）；iOS 同理（SecTrustSetAnchorCertificates）。
 *      - 鸿蒙的 remoteValidation 回调把验证责任完全交给我们，而回调只拿到
 *        **服务器发来的**证书。115 只发了一张叶证书（没配 fullchain），
 *        根证书根本不在手里，无法判定签发关系。
 *   2. 信任边界由 host 白名单承担：只有用户主动登录或扫码的那台服务器才进来
 *      （见 PinnedTls.matches）。其余域名不设 remoteValidation，走系统默认校验。
 *   3. 想恢复完整校验，正确做法是让服务器配 fullchain（叶证书 + 产品 CA 拼接），
 *      然后改为传 caPath —— 那样 netstack 能构建出完整链。
 */

import { DefaultHttpClient } from '@rnoh/react-native-openharmony/src/main/ets/HttpClient/HttpClient';
import type { RequestOptions } from '@rnoh/react-native-openharmony/src/main/ets/HttpClient/types';

import { pinnedTls } from './PinnedTls';

export class PinnedHttpClient extends DefaultHttpClient {
  sendRequest(url: string, requestOptions: RequestOptions) {
    if (!pinnedTls.matches(url)) {
      return super.sendRequest(url, requestOptions);
    }
    requestOptions.remoteValidation = 'skip';
    return super.sendRequest(url, requestOptions);
  }
}
