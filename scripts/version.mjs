#!/usr/bin/env node
// 统一版本号：YY.MDD.N —— 年（两位）. 月日（月不补零、日补零）. 当天第几个包。
// 例：26.904.1（2026-09-04 第 1 个包）、26.904.2、26.1004.1、26.101.1（1 月 1 日）。
// 唯一来源是 apps/desktop/package.json 的 version；文件名、关于页、tag、各平台元数据全部用它。
// 合法 semver、数值单调递增、Windows 四段版本每段 ≤ 65535、electron-updater 可比较。
//
//   pnpm version:date                 # 今天（UTC）；当前版本已是今天则 N+1，否则 N=1
//   pnpm version:date --build 7       # 指定 N
//   pnpm version:date 2026-09-04      # 指定日期，N 同上规则
//   pnpm version:date v26.904.2       # 直接指定版本（CI 从 tag 传入，v 前缀可选）
//   pnpm version:date --print         # 只打印当前版本

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PKG = join(ROOT, 'apps/desktop/package.json')
const pkg = JSON.parse(readFileSync(PKG, 'utf8'))

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: { build: { type: 'string' }, print: { type: 'boolean', default: false } },
})
if (opts.print) {
  console.log(pkg.version)
  process.exit(0)
}

const VERSION_RE = /^v?(\d{2})\.(\d{3,4})\.(\d+)$/
const dateKey = (d) => `${d.getUTCFullYear() % 100}.${d.getUTCMonth() + 1}${String(d.getUTCDate()).padStart(2, '0')}`

let version
const arg = positionals[0]
if (arg && VERSION_RE.test(arg)) {
  version = arg.replace(/^v/, '')
} else {
  let date
  if (!arg) date = new Date()
  else if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) date = new Date(`${arg}T00:00:00Z`)
  else {
    console.error(`无法识别的参数：${arg}。接受 YYYY-MM-DD 或 vYY.MDD.N`)
    process.exit(1)
  }
  const key = dateKey(date)
  let build
  if (opts.build !== undefined) {
    build = Number(opts.build)
  } else {
    const m = VERSION_RE.exec(pkg.version)
    build = m && `${m[1]}.${m[2]}` === key ? Number(m[3]) + 1 : 1
  }
  if (!Number.isInteger(build) || build < 1 || build > 65535) {
    console.error(`构建序号不合法：${opts.build}`)
    process.exit(1)
  }
  version = `${key}.${build}`
}

const m = VERSION_RE.exec(version)
const mdd = Number(m[2]), month = Math.floor(mdd / 100), day = mdd % 100
if (month < 1 || month > 12 || day < 1 || day > 31 || Number(m[3]) > 65535) {
  console.error(`版本不像日期：${version}`)
  process.exit(1)
}

const previous = pkg.version
pkg.version = version
delete pkg.buildVersion
writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n')
console.log(`${previous} -> ${version}  (${PKG.replace(ROOT + '/', '')})`)
