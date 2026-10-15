#!/usr/bin/env node
/**
 * [INPUT]: 依赖 Web 构建产物、Win7 CSS 分析层与命令行选项。
 * [OUTPUT]: 打印摘要并写 JSON；默认报告，strict 在特性或扫描错误存在时失败。
 * [POS]: Chromium 108 CSS 门禁入口；不构建或改写 CSS。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { analyzeStylesheets } from './win7-css.mjs'
import { isMain } from './is-main.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function scanDirectory(input) {
  const inputs = [], errors = []
  function walk(directory) {
    let entries
    try { entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) }
    catch (error) { errors.push({ file: directory, kind: 'read-error', message: error.message }); return }
    for (const entry of entries) {
      const file = join(directory, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && /\.css$/i.test(file)) {
        try { inputs.push({ file: relative(root, file).replaceAll('\\', '/'), css: readFileSync(file, 'utf8') }) }
        catch (error) { errors.push({ file, kind: 'read-error', message: error.message }) }
      }
    }
  }
  walk(input)
  const report = analyzeStylesheets(inputs)
  if (!inputs.length) errors.push({ file: input, kind: 'no-css', message: '没有 CSS 产物；请先构建 Web。' })
  report.errors.push(...errors)
  return report
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    strict: { type: 'boolean', default: false },
    input: { type: 'string', default: join(root, 'apps/web/dist') },
    output: { type: 'string', default: join(root, '.cache/win7-css-report.json') },
  } })
  const report = scanDirectory(resolve(values.input))
  const output = resolve(values.output)
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log(`Chromium 108 CSS：${report.files.length} 个文件，${report.summary.total} 处待适配，${report.errors.length} 个扫描错误`)
  for (const [feature, count] of Object.entries(report.summary.byFeature)) console.log(`  ${feature}: ${count}`)
  console.log('  color-mix 分类：' + Object.entries(report.summary.colorMix).map(([name, count]) => `${name}=${count}`).join(', '))
  for (const error of report.errors) console.error(`  ${error.kind}: ${error.file}: ${error.message}`)
  console.log(`JSON：${output}`)
  if (values.strict && (report.summary.total || report.errors.length)) process.exitCode = 1
}
