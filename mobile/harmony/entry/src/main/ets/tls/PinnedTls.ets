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
 */

import fs from '@ohos.file.fs';
import util from '@ohos.util';
import { cert } from '@kit.DeviceCertificateKit';
import type { common } from '@kit.AbilityKit';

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
export function normalizeOrigin(value: string): string | null {
  const matched = /^(https?):\/\/([^/?#]+)/i.exec(value.trim());
  if (matched === null) return null;
  const scheme = matched[1].toLowerCase();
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
  /** CA 的 PEM 文本；validateChain 用。 */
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
      this.caPemText = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(bytes.buffer));
    } catch {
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
      return;
    }
    this.origins.add(origin);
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

  /** 产品 CA 的 PEM 文本；校验链时用。未准备好时为空串。 */
  caPem(): string {
    return this.caPemText;
  }

  /**
   * 用产品 CA 校验一条证书链，**不做主机名校验**。
   *
   * 与 iOS / Android 同一规则：产品 CA 签的叶证书常常不是请求用的域名
   * （内网 IP、临时环境都是常见情况），所以信任边界是「必须由产品 CA 直接签发」，
   * 而不是「域名匹配」。
   *
   * CertChainValidator 本身只校验链与有效期，不含主机名，这正是我们要的：
   * 设置 trustAnchors 后只认这一张 CA（trustSystemCa=false），
   * 系统根不参与。
   */
  async validateChain(pemCerts: string[]): Promise<boolean> {
    if (pemCerts.length === 0 || this.caPemText.length === 0) return false;
    try {
      const encoder = new util.TextEncoder();
      const chain = await cert.createX509CertChain({
        data: encoder.encodeInto(pemCerts.join('\n')),
        encodingFormat: cert.EncodingFormat.FORMAT_PEM,
      });
      const anchor = await cert.createX509Cert({
        data: encoder.encodeInto(this.caPemText),
        encodingFormat: cert.EncodingFormat.FORMAT_PEM,
      });
      await chain.validate({
        trustAnchors: [{ CACert: anchor }],
        // 只信这一张：系统根不参与，别的主机拿不到产品 CA 的证书就没法冒充
        trustSystemCa: false,
      });
      return true;
    } catch (error) {
      // 链不合法（含签名不符、过期、不是产品 CA 签发）时 validate 抛错
      return false;
    }
  }

  /**
   * 这个 URL 该不该用产品 CA 校验。
   *
   * 只对受信来源、且是加密协议的请求生效：
   * - 不在集合里：外部服务，必须走系统根
   * - http/ws：没有证书可校验
   */
  matches(url: string): boolean {
    if (this.caPath.length === 0 || this.origins.size === 0) return false;
    const target = normalizeOrigin(url);
    if (target === null) return false;
    if (!target.startsWith('https://')) return false;
    return this.origins.has(target);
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
 * 自己定义。第一次调用时把 CA 从 rawfile 复制到沙箱，之后直接用缓存路径。
 */
export function caPathProvider(context: common.UIAbilityContext): (url: string) => string {
  return (url: string): string => {
    pinnedTls.prepare(context);
    return pinnedTls.caPathFor(url);
  };
}
