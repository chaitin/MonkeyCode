/**
 * [INPUT]: 依赖 CSS 分类函数、PostCSS AST 与临时构建产物。
 * [OUTPUT]: 验证变量递归、条件上下文、语法边界及报告/strict 退出契约。
 * [POS]: P1 报告器与后续 P3 共用分类的回归；不依赖真实 Web 产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'
import { analyzeStylesheets, classifyColorMix, collectCustomProperties, FEATURES } from './win7-css.mjs'

const analyze = css => analyzeStylesheets([{ file: 'fixture.css', css }])
const mixes = report => report.findings.filter(item => item.feature === 'color-mix')

test('颜色函数按出现次数统计，color-mix 的四类互斥', () => {
  const report = analyze(`:root { --accent: oklch(.6 .1 90); }
    .a { color: color-mix(in oklab, red, oklab(.5 .1 .1)); }
    .b { color: color-mix(in srgb, var(--accent) 20%, transparent); }
    .c { color: color-mix(in srgb, currentColor, var(--missing)); }
    .d { color: color-mix(in srgb, var(--unknown, blue), white); }`)
  assert.deepEqual(report.summary.colorMix, { static: 1, variables: 1, 'current-color': 1, 'unknown-variables': 1 })
  assert.equal(report.summary.byFeature.oklch, 1)
  assert.equal(report.summary.byFeature.oklab, 1)
  const current = mixes(report)[2]
  assert.equal(current.currentColor, true)
  assert.deepEqual(current.unknownVariables, ['--missing'])
  assert.ok(mixes(report)[3].reasons.includes('missing-definition:--unknown'))
})

test('跨文件索引保留主题、子树、条件与变量间的依赖', () => {
  const report = analyzeStylesheets([
    { file: 'theme.css', css: ':root { --color: red; --alias: var(--color); } .dark [data-accent=blue] { --color: blue; }' },
    { file: 'component.css', css: '@media (min-width: 30px) { .component { --local: green; color: color-mix(in srgb, var(--alias), var(--local)); } }' },
  ])
  const finding = mixes(report)[0]
  assert.equal(finding.classification, 'variables')
  assert.equal(finding.requiresCascade, true)
  assert.deepEqual(finding.variables, ['--alias', '--color', '--local'])
  assert.deepEqual(finding.context, [{ type: 'atrule', name: 'media', params: '(min-width: 30px)' }, { type: 'rule', selector: '.component' }])
  assert.deepEqual(report.customProperties['--color'].map(item => item.selector), [':root', '.dark [data-accent=blue]'])
  assert.equal(report.customProperties['--local'][0].file, 'component.css')
  assert.ok(finding.location.line && finding.location.column)
  assert.equal(finding.value.slice(finding.valueRange.start, finding.valueRange.end), finding.expression)
})

test('递归缺失、循环、CSS 级联关键字和动态值不能误报为静态', () => {
  const report = analyze(`:root { --a: var(--b); --b: var(--a); --c: var(--missing); --d: /* 来源为级联 */ inherit; --e: attr(data-color); --f: red; } .dark { --f: var(--runtime); }
    .a { color: color-mix(in srgb, var(--a), var(--c)); }
    .b { color: color-mix(in srgb, var(--d), var(--e)); }
    .c { color: color-mix(in srgb, var(--f), white); }`)
  assert.ok(mixes(report).every(item => item.classification === 'unknown-variables'))
  assert.ok(mixes(report)[0].reasons.includes('cycle:--a'))
  assert.deepEqual(mixes(report)[1].unknownVariables, ['--d', '--e'])
  assert.deepEqual(mixes(report)[2].unknownVariables, ['--runtime'])
})

test('变量和嵌套回退中的 currentColor 仍归入运行时颜色', () => {
  const report = analyze(':root { --ink: currentColor; } .a { color: color-mix(in srgb, var(--ink), white); background: color-mix(in srgb, var(--no, color-mix(in srgb, currentColor, red)), white); }')
  assert.equal(report.summary.colorMix['current-color'], 3)
  assert.equal(report.summary.colorMix.static, 0)
})

test('@property 初值是带来源的候选定义，分析函数能直接复用 AST', () => {
  const root = postcss.parse('@property --tone { syntax: "<color>"; inherits: true; initial-value: red; }')
  const definitions = collectCustomProperties([{ file: 'theme.css', root }])
  const expression = valueParser('color-mix(in srgb, var(--tone), blue)').nodes[0]
  assert.equal(classifyColorMix(expression, definitions).classification, 'variables')
  assert.equal(definitions.get('--tone')[0].kind, 'registration')
})

test('属性、布局值、lh 与原生 popover 选择器均有独立分类', () => {
  const report = analyze('.a { scrollbar-width: thin; scrollbar-color: red blue; field-sizing: content; grid-template-columns: subgrid; height: calc(2lh + .5lh); } [popover], :popover-open::backdrop { display: block; }')
  for (const feature of ['scrollbar-width', 'scrollbar-color', 'field-sizing', 'subgrid', 'popover']) assert.equal(report.summary.byFeature[feature], 1)
  assert.equal(report.summary.byFeature.lh, 2)
  assert.equal(Object.keys(FEATURES).length, Object.keys(report.summary.byFeature).length)
})

test('supports 中的能力探测单列角色，嵌套选择器保留父级', () => {
  const report = analyze('@supports (color: color-mix(in oklab, red, white)) and (scrollbar-width: thin) { .outer { &:hover { color: color-mix(in oklab, red, white); } } } @supports selector(:popover-open) {}')
  assert.deepEqual(mixes(report).map(item => item.role).sort(), ['condition', 'declaration'])
  const declaration = mixes(report).find(item => item.role === 'declaration')
  assert.deepEqual(declaration.context.slice(1), [{ type: 'rule', selector: '.outer' }, { type: 'rule', selector: '&:hover' }])
  assert.equal(report.summary.byFeature['scrollbar-width'], 1)
  assert.equal(report.summary.byFeature.popover, 1)
})

test('字符串、注释、URL 和同名 class 不产生误报，转义函数名仍识别', () => {
  const report = analyze(String.raw`/* color: oklch(.5 0 0); */
    .popover-content, .foo\:popover-open, .x:popover-open-extra, [data-note=":popover-open"] { content: '1lh subgrid color-mix(in srgb, red, white)'; background: url('oklab(1 0 0).svg'); font-family: subgrid; --lh: 20px; height: 1rlh; }
    .b { color: c\6flor-mix(in srgb, red, white); }`)
  assert.equal(report.summary.total, 1)
  assert.equal(report.summary.colorMix.static, 1)
})

test('媒体与容器条件中的 lh 也参与报告', () => {
  const report = analyze('@media (min-height: 10lh) { .x { color: red; } } @container (width > 3lh) {}')
  assert.equal(report.summary.byFeature.lh, 2)
  assert.equal(report.summary.byRole.condition, 2)
})

test('一个产物无法解析时保留其他产物的发现', () => {
  const report = analyzeStylesheets([{ file: 'bad.css', css: '.a{' }, { file: 'good.css', css: '.a{color:oklch(.5 0 0)}' }])
  assert.equal(report.errors[0].kind, 'parse-error')
  assert.equal(report.summary.total, 1)
})

test('CLI 默认写报告并成功；strict 拒绝问题、解析错误与空目录', t => {
  const directory = mkdtempSync(join(tmpdir(), 'win7-css-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const input = join(directory, 'dist'), output = join(directory, 'report.json')
  mkdirSync(join(input, 'assets'), { recursive: true })
  const file = join(input, 'assets', 'bundle.css')
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./check-win7-css.mjs', import.meta.url)), '--input', input, '--output', output, ...args], { encoding: 'utf8' })
  writeFileSync(file, '.x { color: color-mix(in srgb, var(--runtime), transparent); }')
  assert.equal(run().status, 0)
  const report = JSON.parse(readFileSync(output, 'utf8'))
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.target.version, 108)
  assert.equal(report.summary.colorMix['unknown-variables'], 1)
  assert.equal(run('--strict').status, 1)
  writeFileSync(file, '.x { color: red; }')
  assert.equal(run('--strict').status, 0)
  writeFileSync(file, '.x {')
  assert.equal(run().status, 0)
  assert.equal(run('--strict').status, 1)
  rmSync(file)
  assert.equal(run().status, 0)
  assert.equal(run('--strict').status, 1)
  assert.ok(JSON.parse(readFileSync(output, 'utf8')).errors.some(item => item.kind === 'no-css'))
})
