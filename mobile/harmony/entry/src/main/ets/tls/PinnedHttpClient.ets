/**
 * [INPUT]: 依赖 RNOH 的 DefaultHttpClient 与同目录 PinnedTls。
 * [OUTPUT]: 一个在 pin 来源上改用自定义证书校验、其余请求照旧走系统根的 HttpClient。
 * [POS]: 鸿蒙侧 HTTP 的 TLS 判定点；由 workers/RNOHWorker.ets 作为
 *        RNInstanceOptions.httpClient 注入，Networking TurboModule 的所有请求都经过它。
 * [PROTOCOL]:
 *   1. 为什么要自定义 remoteValidation 而不是只给 caPath：
 *      caPath 只换信任锚，主机名校验仍由 netstack 做。产品 CA 签的叶证书常常
 *      不是请求用的域名（内网 IP、临时环境），那样每个部署都要重签证书，不现实。
 *      remoteValidation 回调拿到完整证书链与 host，由我们决定——规则是
 *      「链必须由产品 CA 签发」，与 iOS / Android 一致。
 *   2. 只对 pin 来源注入回调；其余请求不设 remoteValidation，
 *      保持系统默认（更新检查、第三方模型这些外部 HTTPS 不受影响）。
 *   3. remoteValidation 需要 API 26。低版本上没有这个字段，netstack 会忽略它，
 *      此时只剩 caPath 生效，主机名不匹配仍会失败——那是平台能力上限。
 */

import { DefaultHttpClient } from '@rnoh/react-native-openharmony/src/main/ets/HttpClient/HttpClient';
import type { RequestOptions } from '@rnoh/react-native-openharmony/src/main/ets/HttpClient/types';

import { pinnedTls } from './PinnedTls';

/** remoteValidation 回调的形状；SDK 里是 http.ValidationCallback，这里只关心用到的字段。 */
interface ValidationContextLike {
  pemCerts: string[];
  host: string;
}

export class PinnedHttpClient extends DefaultHttpClient {
  sendRequest(url: string, requestOptions: RequestOptions) {
    if (!pinnedTls.matches(url)) {
      return super.sendRequest(url, requestOptions);
    }
    /*
      只在这一个请求上挂回调。返回 Promise<boolean> 是 SDK 允许的形态，
      慢一点也没关系：握手本来就在等结果。

      直接给传入的 options 补字段，不构造新对象——ArkTS 的
      arkts-no-spread 禁止对象展开，而 RequestOptions 有十几个可选字段，
      逐个拷贝既啰嗦又容易漏。调用方每次都是新建的 options，
      改它不会串到别的请求。
    */
    requestOptions.remoteValidation = (context: ValidationContextLike): Promise<boolean> =>
      pinnedTls.validateChain(context.pemCerts, context.host);
    return super.sendRequest(url, requestOptions);
  }
}
