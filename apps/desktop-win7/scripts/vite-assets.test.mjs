/**
 * [INPUT]: 依赖 esbuild、临时目录、原生路径与文件 URL 转换，以及 vite-assets 插件。
 * [OUTPUT]: 验证 glob 返回原生绝对路径，以及特殊字符目录中的资源打包与动态加载。
 * [POS]: Win7 平台烟测构建补丁的回归；Vite 专有语法一旦变化在这里先失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expandGlob, viteAssets } from './vite-assets.mjs'

test('glob 展开支持 ** 与单个 *，结果按路径排序', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-vite-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'deep/er'), { recursive: true })
  for (const name of ['a.woff2', 'b.ttf', 'deep/c.woff2', 'deep/er/d.woff2']) writeFileSync(join(root, name), '')
  assert.deepEqual(expandGlob(root, '**/*.woff2'), ['a.woff2', 'deep/c.woff2', 'deep/er/d.woff2'].map(name => join(root, name)))
  assert.deepEqual(expandGlob(root, '*.ttf'), [join(root, 'b.ttf')])
  assert.equal(expandGlob(root, 'nothing/*.bin').length, 0)
})

test('esbuild 能把 ?raw、?asset 与 import.meta.glob 一起打包', async t => {
  // esbuild 会解析软链；macOS 临时目录的 /var 与 /private/var 必须指向同一份夹具。
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-vite-assets-build-中文 空格#')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'fonts'), { recursive: true })
  writeFileSync(join(root, 'style.css'), '.x{color:red}')
  writeFileSync(join(root, 'fonts/one.woff2'), '')
  writeFileSync(join(root, 'entry.ts'), `
    import css from './style.css?raw'
    import asset from './fonts/one.woff2?asset'
    const globbed = import.meta.glob('./fonts/**/*.woff2', { eager: true, query: '?asset', import: 'default' })
    export const result = { css, asset, keys: Object.keys(globbed).length }
  `)
  const outfile = join(root, 'out.cjs')
  await build({ entryPoints: [join(root, 'entry.ts')], outfile, bundle: true, platform: 'node', format: 'cjs', plugins: [viteAssets()], logLevel: 'silent' })
  const { result } = await import(pathToFileURL(outfile).href)
  assert.equal(result.css, '.x{color:red}')
  assert.equal(result.asset, join(root, 'fonts/one.woff2'))
  assert.equal(result.keys, 1)
  assert.equal(dirname(outfile), root)
})
