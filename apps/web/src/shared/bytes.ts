/**
 * [INPUT]: 读取字节数和显示它的窗口语言。
 * [OUTPUT]: 提供 formatBytes，按 1024 进制换算并使用当地数字和单位。
 * [POS]: 存储设置、会话上传与桌面更新下载共用同一大小显示规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

export function formatBytes(bytes: number, locale: string): string {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 ? 0 : 1
  return value.toLocaleString(locale, { style: 'unit', unit: units[unit]!, minimumFractionDigits: digits, maximumFractionDigits: digits })
}
