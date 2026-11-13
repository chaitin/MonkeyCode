/**
 * [INPUT]: 依赖 qrcode-generator 的纯 JS 实现。
 * [OUTPUT]: 把配对链接渲染成可直接插入 DOM 的 SVG 字符串。
 * [POS]: 设置页的二维码渲染；只输出 SVG，不依赖 canvas，win7 构建无需特殊处理。
 * 内容由主进程给出，本模块不改写、不裁剪任何参数字符。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import qrcode from 'qrcode-generator'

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
