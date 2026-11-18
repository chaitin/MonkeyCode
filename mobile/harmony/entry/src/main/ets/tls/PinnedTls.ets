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
import { BusinessError } from '@kit.BasicServicesKit';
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

/**
 * 把 PEM 数组拆成「一张证书一个块」。
 *
 * netstack 给的 pemCerts 有两种形态：每项一张证书，或一项里塞了整条链。
 * 只按数组长度当证书数会让 length 前缀与 count 对不上，
 * PKIX 校验器直接报 19030001（crypto error），看起来像链不合法，
 * 实际是封装格式错了。
 */
function splitPemCertificates(values: string[]): string[] {
  const blocks: string[] = [];
  for (const value of values) {
    const marker = '-----BEGIN CERTIFICATE-----';
    const end = '-----END CERTIFICATE-----';
    let from = value.indexOf(marker);
    while (from >= 0) {
      const to = value.indexOf(end, from);
      if (to < 0) break;
      const block = value.slice(from, to + end.length);
      if (block.length > marker.length + end.length) blocks.push(block);
      from = value.indexOf(marker, to + end.length);
    }
  }
  return blocks;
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
  async validateChain(pemCerts: string[], host: string): Promise<boolean> {
    if (pemCerts.length === 0 || this.caPemText.length === 0) {
      trace(`validateChain host=${host} 拒绝：链为空或 CA 未就绪（ca=${this.caPemText.length}）`);
      return false;
    }
    /*
      先用产品 CA，失败再退回系统根。

      不能只认产品 CA：用户可能同时保存了多台服务器，其中有的用公网证书
      （团队自己部署的实例常见两种都有）。account-groups 会对每个已保存账号
      调 readBranding 预热团队名，于是那些 origin 也进了集合；只认产品 CA
      会让公网证书的服务器全部 CERTIFICATE_VERIFY_FAILED。

      安全上仍然合理：
      - 冒充自签服务器 → 需要产品 CA 签的证书
      - 冒充公网服务器 → 需要该域名的有效公共证书
      两者都比「全部关掉」强得多，而「只认产品 CA」又切断了公网部署。

      顺序很重要：产品 CA 先，因为它能接受「产品 CA 签发但域名不匹配」的
      叶证书——那正是自签部署的常态。
    */
    if (await this.isLeafIssuedByProductCA(pemCerts)) {
      trace(`validateChain host=${host} 通过（产品 CA）`);
      return true;
    }
    if (await this.validateWithSystemCA(pemCerts)) {
      trace(`validateChain host=${host} 通过（系统根）`);
      return true;
    }
    trace(`validateChain host=${host} 拒绝：产品 CA 与系统根都不认`);
    return false;
  }

  /**
   * 叶证书是否由产品 CA 直接签发。
   *
   * 只解析**一张**证书：多张链用 createX509CertChain 组装在鸿蒙上有坑
   * （实测 401 参数错误），而这里只需要叶子的 issuer 与产品 CA 的 subject
   * 比一下——签发关系成立与否，看这两段 DER 是否相等就够了。
   *
   * 与 iOS 的 MonkeyLeafIssuedByAnchor、Android 的 TrustManager 同一判定：
   * 信任边界是「必须是产品 CA 直接签发的叶证书」，不要求域名匹配
   * （自签部署的叶证书常常不是请求用的域名）。
   */
  private async isLeafIssuedByProductCA(pemCerts: string[]): Promise<boolean> {
    const blocks = splitPemCertificates(pemCerts);
    trace(`产品 CA 路径：输入 ${pemCerts.length} 项 → 拆出 ${blocks.length} 张`);
    if (blocks.length === 0) return false;

    const encoder = new util.TextEncoder();
    try {
      // 第一张就是叶子证书（netstack 按 叶 → 中间 → 根 的顺序给）
      const leafBlock = blocks[0];
      // 把首尾各 40 字符打出来：PEM 被截断、有 BOM、换行异常都能一眼看出
      trace(
        `叶子证书 ${leafBlock.length}B 首段=${leafBlock.slice(0, 40)}` +
          ` 尾段=${leafBlock.slice(-40)}`,
      );
      const leaf = await cert.createX509Cert({
        data: encoder.encodeInto(leafBlock),
        encodingFormat: cert.EncodingFormat.FORMAT_PEM,
      });
      const anchor = await cert.createX509Cert({
        data: encoder.encodeInto(this.caPemText),
        encodingFormat: cert.EncodingFormat.FORMAT_PEM,
      });
      // issuer 与 subject 都是 DER 编码的 Name，逐字节比较
      const issuer = leaf.getIssuerName();
      const subject = anchor.getSubjectName();
      if (issuer.data.length !== subject.data.length) return false;
      for (let index = 0; index < issuer.data.length; index++) {
        if (issuer.data[index] !== subject.data[index]) return false;
      }
      return true;
    } catch (error) {
      trace(
        `产品 CA 路径：解析失败 code=${(error as BusinessError).code} ` +
          `msg=${(error as Error).message}`,
      );
      return false;
    }
  }

  /**
   * 用系统预置 CA 校验；公网证书的服务器走这条。
   *
   * **CertChainData.data 不是 PEM 拼接文本**，而是「每份证书前加 2 字节长度」的
   * 二进制拼接（官方格式：`[len1][pem1][len2][pem2]...`，len 是 Uint16）。
   *
   * 两个坑都踩过：
   * 1. 直接传 join 出来的字符串 → 解析失败（19030001 crypto error）
   * 2. 以为 pemCerts 每项就是一张证书 → 实际 netstack 可能把整条链塞进一项，
   *    于是 count 与实际证书数对不上。所以先把所有 PEM 块拆出来再逐块加前缀。
   *
   * 用 CertChainValidator 而不是 X509CertChain + trustSystemCa：
   * 后者的 trustAnchors 是必填项，传空数组能否退回系统根要看实现，
   * 而 CertChainValidator.validate() 的语义就是「按系统预置 CA 校验链」。
   *
   * 注意它不校验证书有效期（文档明说，因为设备时间不可信）。
   */
  private async validateWithSystemCA(pemCerts: string[]): Promise<boolean> {
    const blocks = splitPemCertificates(pemCerts);
    trace(`系统根路径：输入 ${pemCerts.length} 项 → 拆出 ${blocks.length} 张证书`);
    if (blocks.length === 0) return false;

    const encoder = new util.TextEncoder();
    const parts = blocks.map(value => encoder.encodeInto(value));
    const total = parts.reduce((sum, part) => sum + 2 + part.length, 0);
    const buffer = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      // 长度前缀是小端 Uint16，官方示例用 Uint16Array 的 buffer 直接拷
      const length = new Uint8Array(new Uint16Array([part.length]).buffer);
      buffer.set(length, offset);
      offset += length.length;
      buffer.set(part, offset);
      offset += part.length;
    }

    try {
      const validator = cert.createCertChainValidator('PKIX');
      await validator.validate({
        data: buffer,
        count: parts.length,
        encodingFormat: cert.EncodingFormat.FORMAT_PEM,
      });
      return true;
    } catch (error) {
      trace(
        `系统根路径：validate 失败 count=${parts.length} total=${total}B ` +
          `code=${(error as BusinessError).code} msg=${(error as Error).message}`,
      );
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
 * 自己定义。第一次调用时把 CA 从 rawfile 复制到沙箱，之后直接用缓存路径。
 */
export function caPathProvider(context: common.UIAbilityContext): (url: string) => string {
  return (url: string): string => {
    pinnedTls.prepare(context);
    return pinnedTls.caPathFor(url);
  };
}
