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
  /** 当前服务端来源；未登录或未配置时为 null。 */
  private origin: string | null = null;
  /** 沙箱里的 CA 路径；准备失败时为空串。 */
  private caPath: string = '';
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
    } catch {
      this.caPath = '';
    }
    return this.caPath;
  }

  /** 登录态变化时调用；传 null 表示退出，回到系统默认校验。 */
  setOrigin(value: string | null): void {
    this.origin = value === null ? null : normalizeOrigin(value);
  }

  /** 当前固定来源，供日志与排查使用。 */
  currentOrigin(): string | null {
    return this.origin;
  }

  /**
   * 这个 URL 该不该用产品 CA 校验。
   *
   * 只对与本机服务端同源、且是加密协议的请求生效：
   * - 非同源：外部服务，必须走系统根
   * - http/ws：没有证书可校验
   */
  matches(url: string): boolean {
    if (this.caPath.length === 0 || this.origin === null) return false;
    const target = normalizeOrigin(url);
    if (target === null) return false;
    if (!target.startsWith('https://')) return false;
    return target === this.origin;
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
    this.origin = null;
    this.caPath = '';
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
