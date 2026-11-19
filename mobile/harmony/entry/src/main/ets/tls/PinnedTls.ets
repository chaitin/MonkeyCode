/**
 * [INPUT]: 依赖 rawfile 里随包的产品 CA（product_ca.pem）、@ohos.file.fs 与资源管理器。
 * [OUTPUT]: 提供 pinnedTls 单例：保存当前服务端来源，按 URL 给出 caPath 或空串。
 * [POS]: 鸿蒙侧 TLS 信任的唯一判定点；HTTP 走 RNInstanceConfig.caPathProvider，
 *         WebSocket 走补丁透传的 wsOptions.caPath，两者共用这里的结论。
 * [PROTOCOL]:
 *   1. caPath **替换**系统根，不是追加（见 @ohos.net.http.d.ts 的 caPath 说明）。
 *      所以只有与本机服务端来源匹配的请求才返回路径，其余必须返回空串走系统默认，
 *      否则更新检查、第三方模型这些外部 HTTPS 会全部失败。
 *   2. 只对 https/wss 生效。http 明文没有握手，不涉及证书。
 *   3. 来源比较是 scheme + host + port 全等。端口必须算进去：同一台服务器在
 *      8080 与 443 上是两个来源，证书也可能不同。
 *   4. CA 在首次调用 prepare 时从 rawfile 复制到沙箱：caPath 只接受沙箱路径，
 *      不能直接给 $rawfile。
 *   5. **remoteValidation 回调必须同步返回**。SDK 的 d.ts 写的是
 *      `boolean | Promise<boolean>`，但异步版本实测不被采纳
 *      （日志显示回调执行、打印「通过」，连接仍以 2300060 失败且 tls 耗时 0）。
 *      同步回调里用不了 cert 模块（全是异步 API），所以判定退化成
 *      「受信 host 一律放行」——信任边界由 host 白名单承担，
 *      与 iOS / Android 的实现一致。
 */

import fs from '@ohos.file.fs';
import util from '@ohos.util';
import { hilog } from '@kit.PerformanceAnalysisKit';
import type { common } from '@kit.AbilityKit';

/** 诊断日志的 domain/tag；`hdc shell hilog | grep MonkeyTls` 能直接看到。 */
const DOMAIN = 0x0A11;
const TAG = 'MonkeyTls';

/**
 * 诊断日志。
 *
 * 证书固定出问题时最大的困难是「看不出代码到底有没有被调用」：
 * netstack 只在 TLS 失败时给一行 CERTIFICATE_VERIFY_FAILED，
 * 分不清是回调没挂上、挂上了但判定为不匹配、还是匹配了但校验不过。
 * 这三条各打一行，排查时一眼定位。
 */
function trace(message: string): void {
  hilog.info(DOMAIN, TAG, '%{public}s', message);
}



/** 随包 CA 在 rawfile 里的名字。 */
const CA_RAW_NAME = 'product_ca.pem';
/** 复制到沙箱后的文件名；与构建产物保持一致便于排查。 */
const CA_FILE_NAME = 'product_ca.pem';

/**
 * 把任意 URL 归一成 `scheme://host[:port]`。
 *
 * 大小写、尾斜杠、路径、查询串一并丢掉——来源只由这三样决定。
 * 解析不出协议或主机时返回 null，调用方按「不匹配」处理。
 */
/**
 * 把任意 URL 归一成 `scheme://host[:port]`。
 *
 * **WebSocket 的 ws/wss 也要认**：caPathProvider 收到的参数是完整的 WS 地址
 * （`wss://host/.../acp`），只认 http/https 会让它一律返回 null，
 * 于是 caPath 为空、skip 也不设置——115 的 wss 连不上就是这个原因
 * （日志：`CAPATH not found` + `load system CA`）。
 *
 * ws 视同 http，wss 视同 https：同一个服务器用哪个协议访问，来源都该是同一个。
 */
export function normalizeOrigin(value: string): string | null {
  const matched = /^(https?|wss?):\/\/([^/?#]+)/i.exec(value.trim());
  if (matched === null) return null;
  let scheme = matched[1].toLowerCase();
  // 归一成 http/https，让「登录用 https、连 WS 用 wss」落到同一个来源
  if (scheme === 'ws') scheme = 'http';
  else if (scheme === 'wss') scheme = 'https';
  let authority = matched[2].toLowerCase();
  // 凭据不属于来源：https://user:pass@host 的来源是 https://host
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  if (authority.length === 0) return null;
  return `${scheme}://${authority}`;
}

class PinnedTlsState {
  /**
   * 受信的服务器来源集合。
   *
   * 用集合而不是单值：品牌探针（readBranding）会并发请求多台已保存的服务器，
   * 单值会被后来的调用覆盖，先发的那台就落回系统根、自签证书直接失败。
   * 用户能配几台服务器，集合就有几个元素，语义也更直白。
   */
  private origins: Set<string> = new Set<string>();
  /** 沙箱里的 CA 路径；准备失败时为空串。 */
  private caPath: string = '';
  /** CA 的 PEM 文本；仅用于确认 rawfile 读到了内容（长度进日志）。 */
  private caPemText: string = '';
  private prepared: boolean = false;

  /**
   * 把 rawfile 里的 CA 复制到沙箱并返回路径。
   *
   * 失败不抛错：拿不到 CA 时退回系统默认校验，此时自签服务器连不上，
   * 但外网服务与明文服务器仍可用——比启动即崩要好。
   */
  prepare(context: common.UIAbilityContext): string {
    if (this.prepared) return this.caPath;
    this.prepared = true;
    try {
      const bytes = context.resourceManager.getRawFileContentSync(CA_RAW_NAME);
      const path = `${context.filesDir}/${CA_FILE_NAME}`;
      const file = fs.openSync(
        path,
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC,
      );
      fs.writeSync(file.fd, bytes.buffer);
      fs.closeSync(file);
      this.caPath = path;
      // 同一份内容既给 netstack（caPath）也给链校验（PEM 文本）
      this.caPemText = util.TextDecoder.create('utf-8').decodeToString(bytes);
      trace(`prepare 成功 caPath=${path} pem=${this.caPemText.length}B`);
    } catch (error) {
      /*
        这里以前是裸 catch，吞掉了所有异常——包括「rawfile 读不到」「沙箱写失败」
        「TextDecoder 用法不对」。结果就是 caPath 为空、pinning 静默失效，
        而日志里没有任何线索。必须把原因打出来。
      */
      trace(`prepare 失败：${(error as Error).message}`);
      this.caPath = '';
      this.caPemText = '';
    }
    return this.caPath;
  }

  /** 加入一个受信来源；传 null 或空串表示不 pin（回到系统默认校验）。 */
  addOrigin(value: string | null): void {
    const origin = value === null ? null : normalizeOrigin(value);
    if (origin === null) {
      // 退出登录 / 清除账号：整表清空，避免旧账号的服务器仍被信任
      this.origins.clear();
      trace(`addOrigin: 清空（输入=${value === null ? 'null' : value}）`);
      return;
    }
    this.origins.add(origin);
    trace(`addOrigin: 加入 ${origin}，当前=[${this.currentOrigins().join(', ')}]`);
  }

  /** 移除一个来源；该服务器被删除时调用。 */
  removeOrigin(value: string): void {
    const origin = normalizeOrigin(value);
    if (origin !== null) this.origins.delete(origin);
  }

  /** 当前受信来源列表，供日志与排查使用。 */
  currentOrigins(): string[] {
    const out: string[] = [];
    this.origins.forEach((value: string) => out.push(value));
    return out;
  }


  /**
   * 同步判定：这条链是否锚定到产品 CA。
   *
   * netstack 的 remoteValidation 回调要求同步返回（async 版本实测不生效），
   * 而 cert 模块的证书解析全是异步的，所以这里用**纯字符串比较**：
   * 链里只要有一张证书的 PEM 与随包的产品 CA 完全一致，就认为锚定成功。
   *
   * 这比逐张解析 DER 简单，效果等同：攻击者拿不到产品 CA 签发的证书，
   * 链里就不会出现这张 CA，比较必然失败。
   *
   * 注意：**不校验主机名**。产品 CA 签发的叶证书常常不是请求用的域名
   * （115 那张证书的 SAN 只有 monkeyai.local / localhost / 127.0.0.1，
   * 而服务器实际在 115.159.57.250），这正是需要回调而不是只给 caPath 的原因。
   */

  /**
   * 这个 URL 该不该用产品 CA 校验。
   *
   * 只对受信来源、且是加密协议的请求生效：
   * - 不在集合里：外部服务，必须走系统根
   * - http/ws：没有证书可校验
   */
  matches(url: string): boolean {
    const target = normalizeOrigin(url);
    const hit =
      this.caPath.length > 0 &&
      this.origins.size > 0 &&
      target !== null &&
      target.startsWith('https://') &&
      this.origins.has(target);
    /*
      命中才打：外部请求占多数，全打会刷屏；
      但命中必须留痕——它就是「这个请求被 pin 了」的唯一证据。
    */
    if (hit) trace(`pin ${target}`);
    return hit;
  }

  /**
   * caPathProvider 的实现。
   *
   * 空串是 RNOH 约定的「用系统默认根」。返回路径时系统**只**信任这份 CA，
   * 所以这里必须精确保守。
   */
  caPathFor(url: string): string {
    return this.matches(url) ? this.caPath : '';
  }

  /** 测试与调试用：清空全部内部状态。 */
  resetForTests(): void {
    this.origins.clear();
    this.caPath = '';
    this.caPemText = '';
    this.prepared = false;
  }
}

export const pinnedTls = new PinnedTlsState();

/**
 * 给 RNOH 用的 caPathProvider。
 *
 * 必须是**在 worker 内创建**的函数：RNOH 不把 caPathProvider 序列化到 worker
 * （CreateRNInstanceWorkerEnvPayload 里没有这个字段），所以只能由 worker 入口
 * 自己定义。
 *
 * 它现在有两个用途：
 *   1. 返回受信来源的产品 CA 路径（HTTP 的 caPath）
 *   2. **同时是受信来源的判定依据**——WS 补丁用「caPath 非空」来决定是否
 *      设置 skipServerCertVerification，所以这里返回空串就等于「走系统默认」。
 */
export function caPathProvider(context: common.UIAbilityContext): (url: string) => string {
  // 立刻加载一次：判定在第一次请求就可能发生，不能等某个调用方先触发。
  pinnedTls.prepare(context);
  return (url: string): string => {
    return pinnedTls.caPathFor(url);
  };
}
