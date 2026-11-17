/**
 * [INPUT]: 依赖 pairing-qr 的两种前缀归一。
 * [OUTPUT]: 提供 PAIRING_FLOW 开关与 presentationPayload；wizard 展示 scheme、applink 展示 https。
 * [POS]: 手机配对的展示形态开关；设置页卡片与侧栏弹窗都读这里，切换只改一个常量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { toAppLinkPayload, toSchemePayload } from './pairing-qr'

/**
 * 配对入口的展示形态。
 *
 * - `wizard`（当前）：先给下载码与「我已安装好 APP」，确认后才展开登录码。
 *   登录码归一成 `monkeyai-mobile://`，老版本 App 也能扫进。
 * - `applink`：直接展示 https App Link 二维码，两步全展开、无按钮、无抽屉。
 *   需要装机版本都支持 App Link 后再切，否则老 App 扫码只会打开网页。
 *
 * 切换时机由发布节奏决定，代码里只保留这一个开关。
 */
export type PairingFlow = 'wizard' | 'applink'
export const PAIRING_FLOW: PairingFlow = 'wizard'

/** 当前是否向导形态；两个入口都用它决定是否启用分步与方案归一。 */
export const pairingWizard = PAIRING_FLOW === 'wizard'

/**
 * 把服务端下发的 qr_payload 归一成当前形态需要展示的前缀。
 * 只改前缀不动 query：服务端校验的是「前缀 + 原字符串」。
 */
export function presentationPayload(payload: string): string {
  return pairingWizard ? toSchemePayload(payload) : toAppLinkPayload(payload)
}
