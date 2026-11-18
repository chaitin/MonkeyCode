/**
 * [INPUT]: 依赖 qrcode-generator 的纯 JS 实现。
 * [OUTPUT]: 把配对链接渲染成可直接插入 DOM 的 SVG 字符串；并在自定义 scheme 与 https App Link 之间按前缀归一。
 * [POS]: 设置页的二维码渲染；只输出 SVG，不依赖 canvas，win7 构建无需特殊处理。
 * [PROTOCOL]:
 *   1. **只改前缀，不动参数字符**：query 原样保留，不重排、不重编码。
 *   2. 展示哪种前缀由 `pairing-flow.ts` 的 PAIRING_FLOW 决定，这里只提供两个方向的归一。
 *   3. 变更时更新此头部，然后检查 guidelines.md
 */
import qrcode from 'qrcode-generator'

/** 边距按模块数计，1 个模块的白边足够定位，也更贴外框。 */
const MARGIN = 1

/** 手机 App 直接识别的自定义 scheme。 */
const PAIR_SCHEME = 'monkeyai-mobile://pair/scan?'
/** 官网 App Link 前缀，含早期不带尾斜杠的形式。 */
const APP_LINK_QUERY = 'https://work.baizhi.cloud/app-link/scan/?'
const LEGACY_APP_LINK_QUERY = 'https://work.baizhi.cloud/app-link/scan?'

/**
 * 把二维码内容归一成自定义 scheme，query 原样保留。
 *
 * 为什么不展示 https：老版本 App 没有 App Link 的 intent filter / associated domain，
 * 系统相机扫出来只会打开网页，扫不进 App。桌面端因此固定下发自定义 scheme，
 * 直到确认装机版本都支持 App Link 再切换。
 */
export function toSchemePayload(payload: string): string {
  const raw = payload.trim()
  if (raw.startsWith(PAIR_SCHEME)) return raw
  for (const prefix of [APP_LINK_QUERY, LEGACY_APP_LINK_QUERY]) {
    if (raw.startsWith(prefix)) return PAIR_SCHEME + raw.slice(prefix.length)
  }
  return raw
}

/** 与 toSchemePayload 相反：把自定义 scheme 归一成官网 App Link，query 原样保留。 */
export function toAppLinkPayload(payload: string): string {
  const raw = payload.trim()
  if (raw.startsWith(APP_LINK_QUERY) || raw.startsWith(LEGACY_APP_LINK_QUERY)) return raw
  if (raw.startsWith(PAIR_SCHEME)) return APP_LINK_QUERY + raw.slice(PAIR_SCHEME.length)
  return raw
}

export function pairingQrSvg(text: string, size = 208): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  const cell = size / (count + MARGIN * 2)
  const parts: string[] = []
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        parts.push(`M${((col + MARGIN) * cell).toFixed(2)} ${((row + MARGIN) * cell).toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`)
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img"><rect width="${size}" height="${size}" fill="#fff"/><path d="${parts.join('')}" fill="#000"/></svg>`
}
