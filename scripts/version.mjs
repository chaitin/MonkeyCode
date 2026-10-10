#!/usr/bin/env node
/**
 * [INPUT]: 依赖桌面包版本、日期参数与 version-format 的版本规则。
 * [OUTPUT]: 提供版本计算与命令入口，更新 desktop 的唯一发行版本号。
 * [POS]: 发布准备的版本写入方；版本格式与发行校验共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 统一版本号：YY.MDD.N —— 年（两位）. 月日（月不补零、日补零）. 当天第几个包。
// 例：26.904.1（2026-09-04 第 1 个包）、26.904.2、26.1004.1、26.101.1（1 月 1 日）。
// 唯一来源是 apps/desktop/package.json 的 version；文件名、关于页、tag、各平台元数据全部用它。
// 格式兼容 SemVer 与 Windows 四段版本；发布时按日期和当天序号递增。
// 解析与校验规则和 CI 的 verify-release.mjs 共用 version-format.mjs，本地写不出 CI 会拒绝的版本号。
//
//   pnpm version:date                 # 今天（UTC）；当前版本已是今天则 N+1，否则 N=1
//   pnpm version:date --build 7       # 指定 N
//   pnpm version:date 2026-09-04      # 指定日期，N 同上规则
//   pnpm version:date v26.904.2       # 直接指定版本，发布 tag 需与它一致（v 前缀可选）
//   pnpm version:date --print         # 只打印当前版本

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dateKey, isValidVersion, parseVersion } from './version-format.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** YYYY-MM-DD 必须是真实日期，2 月 31 日这类输入不能靠 Date 的进位混过去 */
function parseDateArgument(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return null
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error(`无法识别的日期：${text}`)
  return date
}

/** 根据当前版本与参数算出下一个版本；now 为 UTC 时刻，便于测试 */
export function nextVersion({ current, argument, build, now = new Date() }) {
  const direct = argument ? parseVersion(argument) : null
  if (direct) {
    if (build !== undefined) throw new Error('直接指定版本时不能再指定 --build')
    if (!isValidVersion(direct)) throw new Error(`版本不像日期：${argument}`)
    return direct.version
  }
  let date
  if (!argument) date = now
  else {
    date = parseDateArgument(argument)
    if (!date) throw new Error(`无法识别的参数：${argument}。接受 YYYY-MM-DD 或 vYY.MDD.N`)
  }
  const key = dateKey(date)
  let number
  if (build !== undefined) number = Number(build)
  else {
    const previous = parseVersion(current)
    number = previous && `${previous.year % 100}.${previous.month}${String(previous.day).padStart(2, '0')}` === key ? previous.build + 1 : 1
  }
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(`构建序号不合法：${build}`)
  const version = `${key}.${number}`
  if (!isValidVersion(parseVersion(version))) throw new Error(`版本不像日期：${version}`)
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
  pkg.version = version
  delete pkg.buildVersion
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n')
  return `${previous} -> ${version}  (${file.replace(root + '/', '')})`
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(runVersionCommand(process.argv.slice(2), process.env.MONKEYAI_ROOT ?? ROOT))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
