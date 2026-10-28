#!/usr/bin/env node
/**
 * [INPUT]: 依赖 dist-win7、转换配方、运行时颜色白名单及 Web 已安装的 Vite。
 * [OUTPUT]: 原位转换兼容 CSS，向兼容入口注入主题色与壁纸透明度适配脚本，并记录来源摘要。
 * [POS]: Win7 Web 构建最后一步；先校验与打包全部结果，再写入兼容目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { analyzeStylesheets } from './win7-css.mjs'
import { transformWin7Css } from './win7-css-transform.mjs'
import { win7CssRecipe } from './win7-css-recipe.mjs'
import { isMain } from './is-main.mjs'
import { assertRuntimeColorAssignments, RUNTIME_COLOR_VARIABLES, RUNTIME_COLOR_DEFAULTS } from './win7-css-runtime.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const hash = text => createHash('sha256').update(text).digest('hex')
function filesIn(directory, accept) {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = join(directory, entry.name)
    return entry.isDirectory() ? filesIn(file, accept) : entry.isFile() && accept(file) ? [file] : []
  })
}

export async function bundleRuntimeColors(plan) {
  const require = createRequire(join(project, 'apps/web/package.json'))
  const { build, normalizePath } = await import(pathToFileURL(require.resolve('vite')).href)
  const entry = 'virtual:monkeyai-win7-colors'
  const runtime = normalizePath(join(project, 'scripts/win7-css-runtime.mjs'))
  const result = await build({
    configFile: false, root: project, publicDir: false, logLevel: 'silent',
    plugins: [{
      name: 'monkeyai-win7-colors',
      resolveId(id) { if (id === entry) return '\0' + entry },
      load(id) { if (id === '\0' + entry) return `import { installRuntimeColors } from ${JSON.stringify(runtime)}; installRuntimeColors(${JSON.stringify(plan)});` },
    }],
    build: { target: 'chrome108', write: false, lib: { entry, name: 'MonkeyAIWin7Colors', formats: ['iife'] }, rollupOptions: { input: entry }, minify: true },
  })
  const chunks = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output).filter(entry => entry.type === 'chunk')
  if (chunks.length !== 1) throw new Error('Win7 runtime colors must be bundled into one script')
  return chunks[0].code
}

/** pages 为 dist-win7 内需要注入颜色适配脚本的 HTML 入口；测试预览页不叫 index.html。 */
export async function buildWin7Css(directory = join(project, 'apps/web/dist-win7'), { reportFile = join(project, '.cache/win7-css-build.json'), pages = ['index.html'] } = {}) {
  const output = realpathSync(directory)
  if (basename(output) !== 'dist-win7') throw new Error('Only the dedicated dist-win7 output may be transformed')
  const files = filesIn(output, file => file.endsWith('.css'))
  if (!files.length) throw new Error('Build the Win7 Web output before transforming CSS')
  const recipe = win7CssRecipe()
  if (files.some(file => !basename(file).includes(recipe))) throw new Error('CSS recipe changed after Vite emitted asset names; rebuild the Win7 Web output')
  const inputs = files.map(file => ({ file, css: readFileSync(file, 'utf8') }))
  if (!pages.length) throw new Error('At least one Win7 HTML entry is required')
  const documents = pages.map(page => {
    const file = resolve(output, page)
    if (!file.startsWith(output + sep)) throw new Error(`Win7 HTML entry must stay inside dist-win7: ${page}`)
    const html = readFileSync(file, 'utf8')
    if (html.includes('data-win7-colors')) throw new Error('Win7 runtime colors are already installed; rebuild the Win7 Web output')
    if (html.split('</head>').length !== 2) throw new Error(`Win7 HTML must have one head before runtime colors can be installed: ${page}`)
    return { file, html }
  })
  const before = analyzeStylesheets(inputs)
  const referenced = new Set(before.findings.flatMap(finding => finding.variables ?? []))
  // --success 只有字面量回退，没有 CSS 或应用代码赋值；若后来新增定义，必须重新审查。
  const knownMissing = new Set(['--success'])
  const sources = [...filesIn(join(project, 'apps/web/src'), file => /\.tsx?$/.test(file)), ...filesIn(join(project, 'packages/ui/src'), file => /\.tsx?$/.test(file))]
  assertRuntimeColorAssignments(sources.map(file => ({ file: relative(project, file).split(sep).join('/'), source: readFileSync(file, 'utf8') })), referenced)
  const legacyCss = readFileSync(join(project, 'packages/ui/src/styles/legacy/fallbacks.css'), 'utf8').replaceAll('\r\n', '\n')
  const converted = inputs.map(input => ({ ...input, ...transformWin7Css(input.css, { file: input.file, legacyCss, knownMissing, runtimeVariables: RUNTIME_COLOR_VARIABLES, runtimeDefaults: RUNTIME_COLOR_DEFAULTS }), inputSha256: hash(input.css) }))
  const after = analyzeStylesheets(converted)
  if (after.errors.length || after.summary.total) throw new Error('Unconverted Chromium 108 CSS: ' + JSON.stringify({ summary: after.summary, errors: after.errors, examples: after.findings.slice(0, 5) }))
  const plan = { variables: Object.assign({}, ...converted.map(entry => entry.runtime.variables)), defaults: RUNTIME_COLOR_DEFAULTS, rules: converted.flatMap(entry => entry.runtime.rules) }
  let runtimeColors
  if (plan.rules.length) {
    const code = await bundleRuntimeColors(plan)
    const asset = `assets/win7-colors-${recipe}-${hash(code).slice(0, 16)}.js`
    runtimeColors = { asset, code, documents: documents.map(({ file, html }) => ({ file, html: html.replace('</head>', `<script data-win7-colors src="/${asset}"></script></head>`) })) }
  }
  // 所有文件均成功后才改写，失败不会留下半转换的构建目录。
  for (const entry of converted) writeFileSync(entry.file, entry.css)
  if (runtimeColors) {
    writeFileSync(join(output, runtimeColors.asset), runtimeColors.code)
    for (const { file, html } of runtimeColors.documents) writeFileSync(file, html)
  }
  const report = { schemaVersion: 1, recipe, before: before.summary, after: after.summary,
    ...(runtimeColors ? { runtimeColors: { file: runtimeColors.asset, sha256: hash(runtimeColors.code), rules: plan.rules.length, variables: RUNTIME_COLOR_VARIABLES } } : {}),
    files: converted.map(({ file, css, inputSha256, report }) => ({ ...report, file, inputSha256, outputSha256: hash(css) })) }
  mkdirSync(dirname(reportFile), { recursive: true })
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  console.log(`Win7 CSS transformed: ${files.length} file(s), ${before.summary.total} unsupported occurrences → ${after.summary.total}; recipe ${report.recipe}`)
  return report
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { directory: { type: 'string' } } })
  await buildWin7Css(values.directory)
}
