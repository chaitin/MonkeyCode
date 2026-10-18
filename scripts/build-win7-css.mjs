#!/usr/bin/env node
/**
 * [INPUT]: 依赖 dist-win7、转换配方与已知变量的运行时赋值审查。
 * [OUTPUT]: 原位转换兼容 CSS，校验剩余写法，向指定报告路径记录来源摘要。
 * [POS]: Win7 Web 构建最后一步；拒绝写入现代 dist，不静默跳过转换失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { analyzeStylesheets } from './win7-css.mjs'
import { transformWin7Css } from './win7-css-transform.mjs'
import { win7CssRecipe } from './win7-css-recipe.mjs'
import { isMain } from './is-main.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const hash = text => createHash('sha256').update(text).digest('hex')
function filesIn(directory, accept) {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = join(directory, entry.name)
    return entry.isDirectory() ? filesIn(file, accept) : entry.isFile() && accept(file) ? [file] : []
  })
}

export function buildWin7Css(directory = join(project, 'apps/web/dist-win7'), { reportFile = join(project, '.cache/win7-css-build.json') } = {}) {
  const output = realpathSync(directory)
  if (basename(output) !== 'dist-win7') throw new Error('Only the dedicated dist-win7 output may be transformed')
  const files = filesIn(output, file => file.endsWith('.css'))
  if (!files.length) throw new Error('Build the Win7 Web output before transforming CSS')
  const recipe = win7CssRecipe()
  if (files.some(file => !basename(file).includes(recipe))) throw new Error('CSS recipe changed after Vite emitted asset names; rebuild the Win7 Web output')
  const inputs = files.map(file => ({ file, css: readFileSync(file, 'utf8') }))
  const before = analyzeStylesheets(inputs)
  const referenced = new Set(before.findings.flatMap(finding => finding.variables ?? []))
  // --success 只有字面量回退，没有 CSS 或应用代码赋值；若后来新增定义，必须重新审查。
  const knownMissing = new Set(['--success'])
  for (const file of [...filesIn(join(project, 'apps/web/src'), file => /\.tsx?$/.test(file)), ...filesIn(join(project, 'packages/ui/src'), file => /\.tsx?$/.test(file))]) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/(?:['"](--[\w-]+)['"]\s*:|\.setProperty\(\s*['"](--[\w-]+)['"])/g)) {
      const name = match[1] ?? match[2]
      if (referenced.has(name)) throw new Error(`Runtime color assignment must be adapted explicitly: ${file}: ${name}`)
    }
  }
  const legacyCss = readFileSync(join(project, 'packages/ui/src/styles/legacy/fallbacks.css'), 'utf8').replaceAll('\r\n', '\n')
  const converted = inputs.map(input => ({ ...input, ...transformWin7Css(input.css, { file: input.file, legacyCss, knownMissing }), inputSha256: hash(input.css) }))
  const after = analyzeStylesheets(converted)
  if (after.errors.length || after.summary.total) throw new Error('Unconverted Chromium 108 CSS: ' + JSON.stringify({ summary: after.summary, errors: after.errors, examples: after.findings.slice(0, 5) }))
  // 所有文件均成功后才改写，失败不会留下半转换的构建目录。
  for (const entry of converted) writeFileSync(entry.file, entry.css)
  const report = { schemaVersion: 1, recipe, before: before.summary, after: after.summary, files: converted.map(({ file, css, inputSha256, report }) => ({ ...report, file, inputSha256, outputSha256: hash(css) })) }
  mkdirSync(dirname(reportFile), { recursive: true })
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  console.log(`Win7 CSS transformed: ${files.length} file(s), ${before.summary.total} unsupported occurrences → ${after.summary.total}; recipe ${report.recipe}`)
  return report
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { directory: { type: 'string' } } })
  buildWin7Css(values.directory)
}
