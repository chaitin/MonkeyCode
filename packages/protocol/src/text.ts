// 跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做，
// 写进磁盘或交给客户端的结果才会一样：
//   长度上限按 Unicode 码点计，截断不劈开代理对（JS 的 slice 按 UTF-16 码元，Go 的切片按字节，二者都不对）；
//   排序按码点序，不用 localeCompare（结果随 ICU 版本和系统区域设置变）；
//   空白按 JS 正则 \s 的字符集算（含 Unicode 空格与 BOM；Go 的 \s 只含 ASCII 空白，要照 WHITESPACE 写）。

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff

/** 码点数；落单的代理码元各算一个 */
export function codePointLength(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (isHigh(text.charCodeAt(i)) && i + 1 < text.length && isLow(text.charCodeAt(i + 1))) i++
    count++
  }
  return count
}

/** 保留前 max 个码点 */
export function truncateCodePoints(text: string, max: number): string {
  // 码点数不会多于码元数
  if (text.length <= max) return text
  let i = 0
  for (let count = 0; i < text.length && count < max; count++) i += isHigh(text.charCodeAt(i)) && i + 1 < text.length && isLow(text.charCodeAt(i + 1)) ? 2 : 1
  return text.slice(0, i)
}

/** 保留末尾 max 个码点 */
export function tailCodePoints(text: string, max: number): string {
  if (text.length <= max) return text
  let i = text.length
  for (let count = 0; i > 0 && count < max; count++) i -= isLow(text.charCodeAt(i - 1)) && i > 1 && isHigh(text.charCodeAt(i - 2)) ? 2 : 1
  return text.slice(i)
}

/** 按码点序比较（与 Go 的字节序比较 UTF-8 字符串结果相同） */
export function compareCodePoints(a: string, b: string): number {
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!, y = b.codePointAt(j)!
    if (x !== y) return x < y ? -1 : 1
    i += x > 0xffff ? 2 : 1
    j += y > 0xffff ? 2 : 1
  }
  return i < a.length ? 1 : j < b.length ? -1 : 0
}

/** 给人看的名称排序：先不分 ASCII 大小写，再按原文码点序定先后。只折 A–Z：完整的 Unicode 小写各语言实现不一致（İ、词尾 Σ） */
export function compareNames(a: string, b: string): number {
  return compareCodePoints(asciiLower(a), asciiLower(b)) || compareCodePoints(a, b)
}

const asciiLower = (text: string) => text.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 32))

/** JS 正则 \s 与 String.prototype.trim 认的空白，写成显式字符集以便其它实现照搬 */
export const WHITESPACE = '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff'
const runs = new RegExp(`[${WHITESPACE}]+`, 'g')
const edges = new RegExp(`^[${WHITESPACE}]+|[${WHITESPACE}]+$`, 'g')

/** 连续空白折成一个空格并去掉首尾空白 */
export function collapseWhitespace(text: string): string {
  return text.replace(runs, ' ').replace(edges, '')
}
