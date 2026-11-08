#!/usr/bin/env node
/**
 * [INPUT]: 依赖桌面包版本、日期参数与 version-format 的版本规则。
 * [OUTPUT]: 提供版本计算与命令入口，同步现代与兼容桌面、手机包，以及鸿蒙/Android/iOS 全部原生清单的同一发行版本号；新版本永远高于当前版本。
 * [POS]: 发布准备的版本写入方；版本格式与发行校验共用，release.mjs 复用它算版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 统一版本号：YY.MDD.N —— 年（两位）. 月日（月不补零、日补零）. 当天第几个包。
// 例：26.904.1（2026-09-04 第 1 个包）、26.904.2、26.1004.1、26.101.1（1 月 1 日）。
// 唯一来源是 apps/desktop/package.json 的 version；文件名、关于页、tag、各平台元数据全部用它。
// 格式兼容 SemVer 与 Windows 四段版本；发布时按日期和当天序号递增，日期按 Asia/Shanghai 算。
// 解析与校验规则和 CI 的 verify-release.mjs 共用 version-format.mjs，本地写不出 CI 会拒绝的版本号。
// 新版本必须高于当前版本：electron-updater 不会降级，发了更低的号老用户就收不到更新。
//
//   pnpm version:date                 # 今天（Asia/Shanghai）；当前版本已是今天则 N+1，否则 N=1
//   pnpm version:date --build 7       # 指定 N
//   pnpm version:date 2026-09-04      # 指定日期，N 同上规则
//   pnpm version:date v26.904.2       # 直接指定版本，发布 tag 需与它一致（v 前缀可选）
//   pnpm version:date --print         # 只打印当前版本

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { calendarDate, compareVersions, dateKeyOf, isValidVersion, parseVersion, versionCodeOf } from './version-format.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** YYYY-MM-DD 必须是真实日期，2 月 31 日这类输入不能靠 Date 的进位混过去 */
function parseDateArgument(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return null
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error(`无法识别的日期：${text}`)
  return { year, month, day }
}

/** 根据当前版本与参数算出下一个版本；now 是真实时刻，日期按发版时区取 */
export function nextVersion({ current, argument, build, now = new Date() }) {
  const previous = parseVersion(current)
  const previousValid = isValidVersion(previous)
  const direct = argument ? parseVersion(argument) : null
  let version
  if (direct) {
    if (build !== undefined) throw new Error('直接指定版本时不能再指定 --build')
    if (!isValidVersion(direct)) throw new Error(`版本不像日期：${argument}`)
    version = direct.version
  } else {
    let parts
    if (!argument) parts = calendarDate(now)
    else {
      parts = parseDateArgument(argument)
      if (!parts) throw new Error(`无法识别的参数：${argument}。接受 YYYY-MM-DD 或 vYY.MDD.N`)
    }
    let key = dateKeyOf(parts)
    const previousKey = previousValid ? dateKeyOf(previous) : null
    // 自动取今天时，当前版本的日期若更晚（提前写好的版本号、时钟不准），就沿用它的日期把序号加一：版本号只能往前走
    if (!argument && previousValid && compareVersions(`${key}.1`, `${previousKey}.1`) < 0) key = previousKey
    let number
    if (build !== undefined) number = Number(build)
    else number = previousKey === key ? previous.build + 1 : 1
    if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(`构建序号不合法：${build}`)
    version = `${key}.${number}`
    if (!isValidVersion(parseVersion(version))) throw new Error(`版本不像日期：${version}`)
  }
  if (previousValid && compareVersions(version, current) <= 0) {
    throw new Error(`新版本 ${version} 不高于当前版本 ${current}：electron-updater 不会降级，请用更晚的日期或更大的序号`)
  }
  return version
}

/** 命令入口：读写 <root>/apps/desktop/package.json，返回打印的文本 */
export function runVersionCommand(argv, root = ROOT) {
  const { values: opts, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { build: { type: 'string' }, print: { type: 'boolean', default: false } },
  })
  const file = join(root, 'apps/desktop/package.json')
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (opts.print) return pkg.version
  const previous = pkg.version
  const version = nextVersion({ current: previous, argument: positionals[0], build: opts.build })
  writeDesktopVersions(root, version)
  return `${previous} -> ${version}  (${file.replace(root + '/', '')})`
}

/** 所有存在的宿主包和手机原生清单先读取校验；仅修改发行版本字段。鸿蒙 app.json5 与 ohpm 清单一并更新。 */
export function writeDesktopVersions(root, version) {
  const files = ['apps/desktop/package.json', 'apps/desktop-win7/package.json', 'mobile/package.json'].filter(file => existsSync(join(root, file)))
  const packages = files.map(file => ({ file, pkg: JSON.parse(readFileSync(join(root, file), 'utf8')) }))
  // 先校验并准备原生清单；字段缺失时不能先把 package.json 升到新版本。
  const nativeFiles = prepareMobileNativeVersions(root, version)
  for (const { file, pkg } of packages) {
    pkg.version = version
    delete pkg.buildVersion
    writeFileSync(join(root, file), JSON.stringify(pkg, null, 2) + '\n')
  }
  const harmony = writeHarmonyVersion(root, version)
  const mobile = writeHarmonyVersion(root, version, MOBILE_HARMONY_APP, MOBILE_HARMONY_OHPM_MANIFESTS)
  for (const { file, text } of nativeFiles) writeFileSync(join(root, file), text)
  // writeHarmonyVersion 返回该端写入的全部文件；两端各自可能不存在，缺了就跳过。
  return [...files, ...(harmony ?? []), ...(mobile ?? []), ...nativeFiles.map(({ file }) => file)]
}

/**
 * 审核会看 ohpm 清单。只改 AppScope/app.json5 会把模板版本 1.0.0 留在包里。
 * 桌面与手机是两套独立工程，清单路径不同，各自随自己的 AppScope 一起写。
 */
export const HARMONY_OHPM_MANIFESTS = ['harmony/oh-package.json5', 'harmony/electron/oh-package.json5']
export const MOBILE_HARMONY_APP = 'mobile/harmony/AppScope/app.json5'
export const MOBILE_HARMONY_OHPM_MANIFESTS = ['mobile/harmony/oh-package.json5', 'mobile/harmony/entry/oh-package.json5']

/**
 * ohpm 清单缺一份就是工程结构变了，直接报错而不是跳过：
 * 漏写会让包里留着模板版本 1.0.0，而发版提交看起来「成功」。
 * 调用方先确认该端 AppScope/app.json5 存在（writeHarmonyVersion 已处理），
 * 所以「没有这个工程」不会被误判成「清单缺失」。
 */
export function writeHarmonyOhpmVersions(root, version, manifests = HARMONY_OHPM_MANIFESTS) {
  for (const file of manifests) {
    const path = join(root, file)
    if (!existsSync(path)) throw new Error(`${file} 不存在，无法同步 ohpm 版本`)
    const text = readFileSync(path, 'utf8')
    if (!/"version"\s*:/.test(text)) throw new Error(`${file} 里没有 version`)
    const next = text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`)
    if (!next.includes(`"${version}"`)) throw new Error(`${file} 的 version 没有写成 ${version}`)
    writeFileSync(path, next)
  }
  return [...manifests]
}

/** 保留格式与注释，同时更新 Android 和 iOS 所有构建配置的版本。 */
function prepareMobileNativeVersions(root, version) {
  if (!existsSync(join(root, 'mobile/android/app/build.gradle')) && !existsSync(join(root, 'mobile/ios/MonkeyAI.xcodeproj/project.pbxproj'))) return []
  const targets = [
    {
      file: 'mobile/android/app/build.gradle',
      fields: [
        [/\bversionCode\s+\d+/g, `versionCode ${versionCodeOf(version)}`],
        [/\bversionName\s+"[^"]*"/g, `versionName "${version}"`],
      ],
    },
    {
      file: 'mobile/ios/MonkeyAI.xcodeproj/project.pbxproj',
      fields: [
        [/\bCURRENT_PROJECT_VERSION\s*=\s*[^;]+;/g, `CURRENT_PROJECT_VERSION = ${versionCodeOf(version)};`],
        [/\bMARKETING_VERSION\s*=\s*[^;]+;/g, `MARKETING_VERSION = ${version};`],
      ],
    },
  ]
  return targets.filter(({ file }) => existsSync(join(root, file))).map(({ file, fields }) => {
    let text = readFileSync(join(root, file), 'utf8')
    for (const [pattern, replacement] of fields) {
      if (!pattern.test(text)) throw new Error(`${file} 缺少版本字段 ${pattern.source}，拒绝部分更新版本号`)
      pattern.lastIndex = 0
      text = text.replace(pattern, replacement)
    }
    return { file, text }
  })
}

/**
 * 鸿蒙的版本写在 harmony/AppScope/app.json5，与 desktop 的 version 必须一致：
 * versionName 直接用，versionCode 由 versionCodeOf 映射（YYMMDD + 两位序号）。
 * 同一版本也写入 harmony/ 与 harmony/electron/ 的 oh-package.json5。
 *
 * 发版时就改掉，而不是等 package-ohos 临时重写 —— 否则发版提交里的 app.json5 还停在上个版本，
 * 签个已有产物时按 app.json5 命名就会错版本（sign-ohos 为此改成以 HAP 内的 module.json 为准，
 * 但根因是这里没同步）。app.json5 是 JSON5（带注释），按字段名逐个替换，不整体解析重写。
 */
export function writeHarmonyVersion(root, version, file = 'harmony/AppScope/app.json5', manifests = HARMONY_OHPM_MANIFESTS) {
  const path = join(root, file)
  if (!existsSync(path)) return undefined
  let text = readFileSync(path, 'utf8')
  for (const [key, value] of [['versionName', `"${version}"`], ['versionCode', String(versionCodeOf(version))]]) {
    const pattern = new RegExp(`("${key}"\\s*:\\s*)("[^"]*"|\\d+)`)
    if (!pattern.test(text)) throw new Error(`${file} 里没有 ${key}，鸿蒙工程结构可能变了`)
    text = text.replace(pattern, `$1${value}`)
  }
  writeFileSync(path, text)
  return [file, ...writeHarmonyOhpmVersions(root, version, manifests)]
}

if (isMain(import.meta.url)) {
  try {
    console.log(runVersionCommand(process.argv.slice(2), process.env.MONKEYAI_ROOT ?? ROOT))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
