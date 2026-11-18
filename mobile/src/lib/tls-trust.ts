/**
 * [INPUT]: 依赖各端原生模块 MonkeyTls（鸿蒙 ArkTS / Android Kotlin / iOS ObjC）。
 * [OUTPUT]: 提供 setTrustedServerOrigin(serverUrl | null)，把当前服务端来源交给原生网络栈。
 * [POS]: TLS 信任策略的唯一入口；登录态变化时由 App.tsx 调用，其余代码不碰。
 * [PROTOCOL]:
 *   1. 产品 CA 只对本机服务端来源生效，其余请求走系统根。来源比较是
 *      scheme + host + port 全等（见各端实现）。
 *   2. 退出登录必须传 null：否则上一个账号的服务器仍被信任。
 *   3. 原生模块缺失时只记日志、不抛错——TLS 策略是增强能力，
 *      缺了它就是「自签服务器连不上」，不应该让 App 启动失败。
 *   4. 三端的原生实现都在同一次登录态变化里被调用，任何一端缺模块都会在日志里留痕。
 */

import { Platform, TurboModuleRegistry } from 'react-native';

import { createLogger } from '../lib/log';

const log = createLogger('tls');

/** 原生模块名；三端必须逐字一致。 */
export const TLS_MODULE = 'MonkeyTls';

interface TlsModule {
  /**
   * 传空串表示清空全部（退出登录）；非空表示加入受信集合。
   *
   * 必须是 Promise：原生侧派发到模块队列异步执行，
   * 不 await 就发请求等于没登记。
   */
  setOrigin(origin: string): Promise<void>;
  /** 当前受信来源，调试用。部分端可能没实现。 */
  currentOrigin?(): string;
  /**
   * 诊断：补丁是否装上、受信集合、CA 是否读到。
   *
   * 定位证书问题时先看这个，不用靠读日志猜。
   * 三端字段一致（platform / handlerInstalled / websocketInstalled / origins / caLoaded）。
   */
  diagnose?(): Promise<Record<string, unknown>>;
}

function nativeModule(): TlsModule | null {
  try {
    const module = TurboModuleRegistry.get(TLS_MODULE) as TlsModule | null;
    return module && typeof module.setOrigin === 'function' ? module : null;
  } catch (error) {
    log.warn('取 TLS 模块失败', { error: String(error) });
    return null;
  }
}

/**
 * 把 serverUrl 归一成 `scheme://host[:port]`。
 *
 * ws / wss 也认：鸿蒙的 caPathProvider 收到的是完整 WS 地址
 * （`wss://host/.../acp`），只认 http/https 会让它返回空串，
 * 于是 caPath 与 skip 都不设，wss 连接必然失败。
 * ws 视同 http、wss 视同 https，让「登录用 https、连 WS 用 wss」落到同一来源。
 *
 * 原生侧各自也会归一并比较；这里先归一只是为了让日志里看到的就是真正被比较的值。
 * 解析失败返回空串。
 */
export function originOf(serverUrl: string | null | undefined): string {
  if (!serverUrl) return '';
  const matched = /^(https?|wss?):\/\/([^/?#]+)/i.exec(serverUrl.trim());
  if (!matched) return '';
  let scheme = matched[1].toLowerCase();
  if (scheme === 'ws') scheme = 'http';
  else if (scheme === 'wss') scheme = 'https';
  let authority = matched[2].toLowerCase();
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  return authority ? `${scheme}://${authority}` : '';
}

/**
 * 告诉原生网络栈：这个来源用产品 CA 校验。
 *
 * 传 null 或空串表示清空全部（退出登录、未登录）。
 *
 * 是**加入集合**而不是覆盖：品牌探针会并发请求多台已保存的服务器，
 * 覆盖会让先发的那台落回系统根、自签证书直接失败。
 *
 * **返回 Promise，调用方必须 await**：原生方法派发到模块队列异步执行，
 * 不等它就发请求，等于这条来源还没登记——自签服务器必然握手失败。
 */
export async function setTrustedServerOrigin(
  serverUrl: string | null,
): Promise<void> {
  const origin = originOf(serverUrl);
  const module = nativeModule();
  if (!module) {
    log.info('TLS 模块不可用，跳过证书固定', { platform: String(Platform.OS), origin });
    return;
  }
  try {
    await module.setOrigin(origin);
    log.info('已设置受信服务端来源', { origin: origin || '(cleared)' });
  } catch (error) {
    log.warn('设置受信服务端来源失败', { error: String(error) });
  }
}

/**
 * 诊断当前 TLS 状态。
 *
 * 排查自签服务器连不上时先调这个：补丁没装上（pod 没 install、
 * 类名对不上）与「装上了但来源没登记」是两种完全不同的故障，
 * 从日志里分不出来。
 */
export async function diagnoseTlsTrust(): Promise<Record<string, unknown>> {
  const module = nativeModule();
  if (!module) {
    return { platform: String(Platform.OS), module: 'missing' };
  }
  if (typeof module.diagnose !== 'function') {
    return { platform: String(Platform.OS), module: 'no-diagnose' };
  }
  try {
    const result = await module.diagnose();
    log.info('TLS 诊断', result);
    return result;
  } catch (error) {
    return { platform: String(Platform.OS), error: String(error) };
  }
}
