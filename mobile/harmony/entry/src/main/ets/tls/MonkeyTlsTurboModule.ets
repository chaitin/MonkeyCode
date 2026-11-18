/**
 * [INPUT]: 依赖 RNOH 的 AnyThreadTurboModule 与同目录 PinnedTls。
 * [OUTPUT]: TurboModule `MonkeyTls`，方法 setOrigin(originOrEmpty)。
 * [POS]: 鸿蒙侧 TLS 信任策略的桥接层；由 src/lib/tls-trust.ts 在登录态变化时调用。
 * [PROTOCOL]:
 *   1. 方法名与 JS 侧 src/lib/tls-trust.ts 的调用逐字一致，写错不会编译失败，
 *      运行时只会拿到 undefined。
 *   2. CPP 侧要有对应分支（cpp/MonkeyNativePackage.h 的 methodMap_）。
 *   3. 传空串表示「回到系统默认校验」。JS 侧退出登录时必须传空串，
 *      否则上一个账号的服务器仍会被产品 CA 信任。
 */

import { AnyThreadTurboModule, AnyThreadTurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import { pinnedTls } from './PinnedTls';

export class MonkeyTlsTurboModule extends AnyThreadTurboModule {
  public static readonly NAME = 'MonkeyTls';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /**
   * 设置受信的服务器来源。
   *
   * @param origin 形如 `https://host:port`；空串或 null 表示清空全部（退出登录）。
   */
  setOrigin(origin: string | null): void {
    // 顺带把 CA 落盘：caPathProvider 第一次被调用时可能早于这次调用。
    pinnedTls.prepare(this.ctx.uiAbilityContext);
    pinnedTls.addOrigin(origin === null || origin.length === 0 ? null : origin);
  }

  /** 当前受信来源列表，供 JS 侧核对与日志使用。 */
  currentOrigin(): string {
    return pinnedTls.currentOrigins().join(',');
  }
}
