/**
 * [INPUT]: 依赖 qrcode-generator 的纯 JS 实现。
 * [OUTPUT]: 把配对链接渲染成可直接插入 DOM 的 SVG 字符串；并把两种 scheme 归一成 https 形式。
 * [POS]: 设置页的二维码渲染；只输出 SVG，不依赖 canvas，win7 构建无需特殊处理。
 * [PROTOCOL]:
 *   1. **只改前缀，不动参数字符**：query 原样保留，不重排、不重编码。
 *      服务端校验的就是“前缀 + 原字符串”，重编码会让签名对不上。
 *   2. 自定义 scheme 与 https 两种前缀都归一到 https：手机端两种都认，
 *      但 https 形式能被系统相机直接唤起 App，方便现场验证。
 *   3. 归一失败（前缀不认识）就原样渲染，不探测、不报错。
 *   4. 变更时更新此头部，然后检查 guidelines.md
 */
import qrcode from 'qrcode-generator'

/**
 * 手机端认的两种配对前缀；并列顺序即优先级。
 *
 * 与 mobile/src/lib/qr-payload.ts 与 runtime controlplane/pairing.go 的白名单保持一致：
 * 少一个就会让那种下发形式渲染成扫不出来的二维码。
 */
const PAIR_SCHEME_PREFIX = 'monkeyai-mobile://pair/scan?'
const APP_LINK_PREFIX = 'https://work.baizhi.cloud/app-link/scan/?'
/** 早期不带尾斜杠的链接，归一时一并含进去。 */
const LEGACY_APP_LINK_PREFIX = 'https://work.baizhi.cloud/app-link/scan?'

/**
 * 把配对链接的前缀统一成 https 形式，query 原样保留。
 *
 * 为什么要做：服务端现在可能下发 `monkeyai-mobile://pair/scan?...`，
 * 这种链接只有手机 App 自带扫码能识别，系统相机扫出来只是一串文本。
 * 换成 https 后，两种扫法都能唤起 App，且不需要服务端改动。
 *
 * 只动前缀：服务端校验的是“任一白名单前缀 + 原 query”，
 * 对 query 重排或重编码都会让 v/server/id/secret 的值对不上。
 */
export function toAppLinkPayload(payload: string): string {
  const raw = payload.trim()
  // 已经是 https（含旧版不带尾斜杠的）就原样返回，避免二次改写。
  if (raw.startsWith(LEGACY_APP_LINK_PREFIX)) return raw
  if (raw.startsWith(PAIR_SCHEME_PREFIX)) {
    return APP_LINK_PREFIX + raw.slice(PAIR_SCHEME_PREFIX.length)
  }
  // 不认识的前缀不猜：原样交给下游，至少不会比现在更糟。
  return raw
}

/** 边距按模块数计，2 个模块在白底上足够被相机识别。 */
const MARGIN = 2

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
