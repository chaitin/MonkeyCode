/**
 * [INPUT]: 依赖 esbuild、临时目录与 vite-assets 插件。
 * [OUTPUT]: 验证 glob 展开与 ?raw / ?asset 的解析，确保平台烟测能打包桌面主进程源码。
 * [POS]: Win7 平台烟测构建补丁的回归；Vite 专有语法一旦变化在这里先失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'
import { expandGlob, viteAssets } from './vite-assets.mjs'

test('glob 展开支持 ** 与单个 *，结果按路径排序', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-vite-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'deep/er'), { recursive: true })
  for (const name of ['a.woff2', 'b.ttf', 'deep/c.woff2', 'deep/er/d.woff2']) writeFileSync(join(root, name), '')
  assert.deepEqual(expandGlob(root, '**/*.woff2').map(path => path.slice(root.length + 1)), ['a.woff2', 'deep/c.woff2', 'deep/er/d.woff2'])
  assert.deepEqual(expandGlob(root, '*.ttf').map(path => path.slice(root.length + 1)), ['b.ttf'])
  assert.equal(expandGlob(root, 'nothing/*.bin').length, 0)
})

test('esbuild 能把 ?raw、?asset 与 import.meta.glob 一起打包', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-vite-assets-build-'))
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
  const { result } = await import(outfile)
  assert.equal(result.css, '.x{color:red}')
  assert.equal(result.asset, join(root, 'fonts/one.woff2'))
  assert.equal(result.keys, 1)
  assert.equal(dirname(outfile), root)
})
