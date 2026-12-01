/**
 * [INPUT]: 依赖正式 Electron Vite 配置、临时构建目录和 Node 模块加载钩子。
 * [OUTPUT]: 验证主包无 sharp 入口、设计包在禁用原生模块时完成注册初始化、worker 单独报告 CPU 不兼容。
 * [POS]: 图片原生依赖的真实构建边界回归；不覆盖旧 CPU 实机或安装器验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../package.json', import.meta.url))
const { build } = await import(pathToFileURL(require.resolve('electron-vite')).href)

// 子进程执行正式 bundle；无论 require 还是 import，原生模块都由同一钩子拒绝。
const bootstrap = String.raw`
const { registerHooks, createRequire } = require('node:module')
const { EventEmitter } = require('node:events')
const [entry, mode, desktop] = process.argv.slice(1)
const projectRequire = createRequire(desktop + '/package.json')
let attempts = 0
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'sharp' || specifier.startsWith('@img/') || specifier.startsWith('@neplex/')) {
    attempts++
    throw new Error('Unsupported CPU: Prebuilt binaries for Linux x64 require v2 microarchitecture')
  }
  try { return next(specifier, context) }
  catch (error) {
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) throw error
    return next(projectRequire.resolve(specifier), context)
  }
}})
const port = process.parentPort = new EventEmitter()
const timer = setTimeout(() => { process.stderr.write('bundle smoke timed out'); process.exit(1) }, 8000)
port.postMessage = value => {
  if (mode !== 'worker') return
  if (!value.ok || value.result?.reason !== 'unsupported_cpu' || attempts !== 1) process.exit(2)
  process.stdout.write(JSON.stringify({ mode, attempts, result: value.result }))
  clearTimeout(timer); process.exit(0)
}
const stderr = process.stderr.write.bind(process.stderr)
process.stderr.write = (chunk, ...args) => {
  if (mode === 'design' && String(chunk).includes('ready version=bundle-test')) {
    if (attempts) process.exit(3)
    process.stdout.write(JSON.stringify({ mode, attempts, ready: true }))
    clearTimeout(timer)
    queueMicrotask(() => process.emit('SIGTERM'))
  }
  return stderr(chunk, ...args)
}
require(entry)
if (attempts) process.exit(4)
if (mode === 'worker') port.emit('message', { data: { version: 1, generation: 1, requestId: 'probe', timeoutMs: 1000, job: { type: 'probe' } } })
else {
  port.emit('message', { data: { type: 'image-preflight', result: { state: 'failed', reason: 'unsupported_cpu' } } })
  port.emit('message', { data: { type: 'init', version: 'bundle-test', expertDir: desktop + '/../../packages/design-expert', ca: require('node:tls').rootCertificates[0] } })
}
`

test('production bundles isolate unavailable native images from main and design startup', { timeout: 60_000 }, async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'monkeyai-image-boundary-build-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const previousCwd = process.cwd()
  // externalizeDepsPlugin 按构建进程 cwd 读取生产依赖；与正式 desktop build 保持一致。
  process.chdir(desktop)
  try { await build({ root: desktop, configFile: join(desktop, 'electron.vite.config.ts'), build: { outDir }, logLevel: 'error', ignoreConfigWarning: true }) }
  finally { process.chdir(previousCwd) }
  const main = readFileSync(join(outDir, 'main/index.js'), 'utf8')
  assert.doesNotMatch(main, /(?:require|import)\(["'](?:sharp|@neplex\/vectorizer)["']\)/)
  const entries = readdirSync(join(outDir, 'main')).filter(name => name.endsWith('.js')).map(name => ({ file: join(outDir, 'main', name), code: readFileSync(join(outDir, 'main', name), 'utf8') }))
  const design = entries.find(entry => entry.code.includes('function createImageProcessing('))
  const worker = entries.find(entry => entry.code.includes('function createImageOperations('))
  assert.ok(design); assert.ok(worker); assert.notEqual(design.file, worker.file)
  for (const [mode, entry] of [['design', design], ['worker', worker]]) {
    const result = spawnSync(process.execPath, ['-e', bootstrap, entry.file, mode, desktop], { encoding: 'utf8', timeout: 12_000, maxBuffer: 1024 * 1024 })
    assert.equal(result.status, 0, `${mode}: ${result.stderr}\n${result.error ?? ''}`)
    const report = JSON.parse(result.stdout)
    assert.equal(report.mode, mode)
    assert.equal(report.attempts, mode === 'worker' ? 1 : 0)
  }
})
