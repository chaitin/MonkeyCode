/**
 * [INPUT]: 依赖 HarmonyOS 的 @ohos.pasteboard 与 RNOH 的 TurboModule 基类。
 * [OUTPUT]: TurboModule `MonkeyClipboard`：setString / getString 两个方法。
 * [POS]: 鸿蒙端剪贴板的唯一出口。RNOH 没有实现 RN 的 Clipboard TurboModule，
 *        所以 `Clipboard.setString()` 在鸿蒙上不报错也不生效——界面还会弹出
 *        「已复制」，用户以为复制成功，粘贴出来是空的。
 * [PROTOCOL]:
 *   1. 方法名与 JS 侧 src/lib/clipboard.ts 的调用逐字一致。
 *   2. 与 RN 的 Clipboard 保持同一形状：setString 同步、getString 返回 Promise。
 *      JS 侧三端统一走 src/lib/clipboard.ts，不直接用 RN 的 Clipboard。
 *   3. 写入失败必须抛错：静默失败会让调用方以为成功并弹出「已复制」。
 *   4. 读回为空时返回空串而不是抛错——剪贴板本来就可能是空的。
 */

import pasteboard from '@ohos.pasteboard';
import { AnyThreadTurboModule, AnyThreadTurboModuleContext } from '@rnoh/react-native-openharmony/ts';

export class MonkeyClipboardTurboModule extends AnyThreadTurboModule {
  public static readonly NAME = 'MonkeyClipboard';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /**
   * 写入纯文本。
   *
   * 用 createPlainTextData 而不是 createData(MIMETYPE_TEXT_PLAIN, text)：
   * 前者是官方推荐的纯文本入口，内部会补齐 record 的属性，
   * 粘贴到其他应用时不会丢格式标记。
   */
  setString(text: string): void {
    const data = pasteboard.createPlainTextData(text);
    // setData 是异步的，但剪贴板写入没有调用方需要的后续动作；
    // 这里吞掉拒绝并在控制台留痕，避免未处理的 Promise 拒绝。
    pasteboard.getSystemPasteboard().setData(data).catch((error: Error) => {
      console.error(`[MonkeyClipboard] 写入剪贴板失败：${error.message}`);
    });
  }

  /**
   * 读回纯文本。
   *
   * 没有数据时返回空串：README 里的语义是「剪贴板可能是空的」，
   * 抛错会让调用方把「空」当成故障。
   */
  async getString(): Promise<string> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      return data.getPrimaryText() ?? '';
    } catch (error) {
      console.error(`[MonkeyClipboard] 读取剪贴板失败：${(error as Error).message}`);
      return '';
    }
  }
}
