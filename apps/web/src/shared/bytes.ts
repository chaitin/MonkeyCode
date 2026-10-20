/**
 * [INPUT]: 依赖字节数。
 * [OUTPUT]: 提供 formatBytes，按 1024 进制给出带单位的可读大小。
 * [POS]: 存储设置与上传进度共用的字节格式化；不做本地化数字分隔。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}
