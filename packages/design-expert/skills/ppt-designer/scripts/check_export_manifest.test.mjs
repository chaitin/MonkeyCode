import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkManifest } from './check_export_manifest.mjs'

const root = await mkdtemp(join(tmpdir(), 'ppt-manifest-'))
const slide = join(root, 'slide-1')
const slide2 = join(root, 'slide-2')
await mkdir(slide)
await mkdir(slide2)
const theme = `--deck-background:#fff;--deck-text:#111;--deck-primary:#123456;--deck-accent:#abcdef;--deck-radius:8px;--deck-shadow:0 2px 8px #0002;--deck-font-title:Inter;--deck-font-body:Inter;`
await writeFile(join(slide, 'index.html'), `<style>:root{${theme}}</style><main data-ppt-slide data-deck-theme="business"><h1>结论</h1></main>`)
await writeFile(join(slide2, 'index.html'), `<style>:root{${theme}}</style><main data-ppt-slide data-deck-theme="business"><h1>证据</h1></main>`)
const manifest = join(root, 'slide-manifest.json')
await writeFile(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 1, artifact_path: slide }, { slide_index: 2, artifact_path: slide2 }] }))
assert.deepEqual(await checkManifest(manifest), [])
const chart = JSON.stringify({ type: 'line', alt: '收入趋势', categories: ['Q1', 'Q2'], series: [{ name: '收入', values: [12, 18] }] })
await writeFile(join(slide2, 'index.html'), `<style>:root{${theme}}</style><main data-ppt-slide data-deck-theme="business"><h1>证据</h1><figure data-ppt-chart><script type="application/json" data-ppt-chart-spec>${chart}</script><svg><text>趋势</text></svg></figure></main>`)
assert.deepEqual(await checkManifest(manifest), [])
await writeFile(join(slide2, 'index.html'), `<style>:root{${theme}}</style><main data-ppt-slide data-deck-theme="business"><h1>证据</h1><figure data-ppt-chart><svg><text>趋势</text></svg></figure></main>`)
assert.ok((await checkManifest(manifest)).some(error => error.includes('chart spec count mismatch')))
await writeFile(join(slide2, 'index.html'), `<style>:root{${theme.replace('#abcdef', '#ff0000')}}</style><main data-ppt-slide data-deck-theme="business"><h1>证据</h1></main>`)
assert.ok((await checkManifest(manifest)).some(error => error.includes('theme differs')))
await writeFile(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 2, artifact_path: slide }] }))
assert.ok((await checkManifest(manifest)).some(error => error.includes('contiguous')))
console.log('check_export_manifest ok')
