/**
 * [INPUT]: 依赖日期、版本字符串与数值比较。
 * [OUTPUT]: 提供日期版本的解析、校验、生成前缀和比较函数。
 * [POS]: version 与 verify-release 共用的版本规则，不读写项目文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 版本号 YY.MDD.N 的唯一解析与校验：version.mjs 生成、verify-release.mjs 校验 tag，两边共用一套规则。
// 年两位不能以 0 开头，月日段不补零（9 月 4 日是 904，10 月 4 日是 1004），序号从 1 起。

export const VERSION_RE = /^v?([1-9]\d)\.([1-9]\d{2,3})\.([1-9]\d*)$/

/** 解析 YY.MDD.N（可带 v 前缀）；格式不对返回 null，日期是否真实见 isValidVersion */
export function parseVersion(text) {
  const match = VERSION_RE.exec(typeof text === 'string' ? text : '')
  if (!match) return null
  const mdd = Number(match[2])
  return { version: text.replace(/^v/, ''), year: 2000 + Number(match[1]), month: Math.floor(mdd / 100), day: mdd % 100, build: Number(match[3]) }
}

/** 日期必须真实存在，序号不能超过 Windows 版本段的上限 */
export function isValidVersion(parsed) {
  if (!parsed) return false
  const date = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day))
  return date.getUTCFullYear() === parsed.year && date.getUTCMonth() === parsed.month - 1 && date.getUTCDate() === parsed.day && parsed.build <= 65535
}

/** 某个 UTC 日期对应的 YY.MDD 前缀 */
export function dateKey(date) {
  return `${date.getUTCFullYear() % 100}.${date.getUTCMonth() + 1}${String(date.getUTCDate()).padStart(2, '0')}`
}

/** 按 SemVer 的数值语义比较两个版本，electron-updater 用的就是这套规则 */
export function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b)
  if (!left || !right) throw new Error(`无法比较的版本：${a} / ${b}`)
  for (const [x, y] of [[left.year, right.year], [left.month * 100 + left.day, right.month * 100 + right.day], [left.build, right.build]]) {
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}
