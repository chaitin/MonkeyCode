/**
 * [INPUT]: 依赖日期、版本字符串、发版时区与数值比较。
 * [OUTPUT]: 提供日期版本的解析、校验、时区日期、生成前缀、比较函数与 HarmonyOS versionCode 映射。
 * [POS]: version、verify-release、release-gate 与 package-ohos 共用的版本规则，不读写项目文件。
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

/** HarmonyOS versionCode 是 32 位有符号整数 */
const HARMONY_VERSION_CODE_MAX = 2_147_483_647

/**
 * HarmonyOS 的 versionCode 是 32 位有符号整数（上限 2147483647），且每次上架必须严格递增。
 *
 * 直接拼 YYMMDD + zz：`YY×10^6 + MM×10^4 + DD×10^2 + zz`，例 26.1016.7 → 26101607。
 * 位数固定八位，最大 99123199，远低于上限；日期位单调，zz 两位所以同一天内也单调。
 *
 * 与 desktop 的 `YY.MDD.N` 只差一个前导零：MDD 的 904 就是 MM=9、DD=04，
 * 所以这里用 parseVersion 解出来的 month/day 各补两位，不要拿 MDD 直接乘。
 *
 * zz 只留两位，因此当天第 100 个包开始无法映射 —— 上游允许到 65535，
 * 但一天发 100 个包不现实，遇到时报错好过悄悄生成重复的 versionCode。
 */
export function versionCodeOf(version) {
  const parsed = parseVersion(version)
  if (!isValidVersion(parsed)) throw new Error(`版本号 ${version} 不是合法的 YY.MDD.N，无法映射成 HarmonyOS versionCode`)
  if (parsed.build > 99) {
    throw new Error(`版本号 ${version} 的当天序号 ${parsed.build} 超过 99：HarmonyOS 的 versionCode 用两位表示当天序号（YYMMDDzz）`)
  }
  const code = (parsed.year % 100) * 1_000_000 + parsed.month * 10_000 + parsed.day * 100 + parsed.build
  if (code > HARMONY_VERSION_CODE_MAX) throw new Error(`版本号 ${version} 映射出的 versionCode ${code} 超过 HarmonyOS 上限 ${HARMONY_VERSION_CODE_MAX}`)
  return code
}
