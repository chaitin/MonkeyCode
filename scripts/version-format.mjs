/**
 * [INPUT]: 依赖日期、版本字符串、发版时区与数值比较。
 * [OUTPUT]: 提供日期版本的解析、校验、时区日期、生成前缀和比较函数。
 * [POS]: version、verify-release 与 release-gate 共用的版本规则，不读写项目文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 版本号 YY.MDD.N 的唯一解析与校验：version.mjs 生成、verify-release.mjs 校验 tag，两边共用一套规则。
// 年两位不能以 0 开头，月日段不补零（9 月 4 日是 904，10 月 4 日是 1004），序号从 1 起。

export const VERSION_RE = /^v?([1-9]\d)\.([1-9]\d{2,3})\.([1-9]\d*)$/

/** 发版按这个时区算日期：团队按北京时间发版，按 UTC 算的话每天 0 点到 8 点之间会差一天 */
export const VERSION_TIME_ZONE = 'Asia/Shanghai'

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

/** 某个时刻在发版时区里的年月日 */
export function calendarDate(date, timeZone = VERSION_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(date)
  const pick = type => Number(parts.find(part => part.type === type).value)
  return { year: pick('year'), month: pick('month'), day: pick('day') }
}

/** 年月日对应的 YY.MDD 前缀 */
export function dateKeyOf({ year, month, day }) {
  return `${year % 100}.${month}${String(day).padStart(2, '0')}`
}

/** 某个时刻在发版时区对应的 YY.MDD 前缀 */
export function dateKey(date, timeZone = VERSION_TIME_ZONE) {
  return dateKeyOf(calendarDate(date, timeZone))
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
