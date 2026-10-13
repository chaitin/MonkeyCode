/**
 * [INPUT]: 依赖 Office 预览服务监督源码、子进程替身与临时资源目录。
 * [OUTPUT]: 验证就绪端口、崩溃退避、停止回收与随包字体配置。
 * [POS]: 桌面 Office 服务生命周期回归；不启动真实预览进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 预览服务子进程监督：spawn 带随机 token，从 stdout 的 ready 行读端口，
// 崩溃后按指数退避重启，熔断后暂停；stop 之后不再拉起。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const tick = () => new Promise(resolve => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

function fixture(binPath = '/bin/office-preview-server', { packaged = true, resources = join(tmpdir(), 'office-server-no-resources') } = {}) {
  const children = []
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    killed = []
    exitCode = null
    pid = 3000 + children.length
    kill(signal) { this.killed.push(signal); return true }
    ready(port) { this.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'ready', port }) + '\n')) }
    crash(code = 1) { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code) }
  }
  const childProcess = { spawn: (bin, args, options) => { const child = new Child(); child.bin = bin; child.args = args; child.options = options; children.push(child); return child } }
  const appEvents = new Map()
  const module = loadModule(join(desktop, 'office-preview-server.ts'), {
    electron: { app: { isPackaged: packaged, on: (name, handler) => appEvents.set(name, handler) } },
    'node:child_process': childProcess,
    './paths': { resourcesDir: resources },
    './restart-policy': loadModule(join(desktop, 'restart-policy.ts')),
    './runtime-bin': { officePreviewBin: () => binPath },
  })
  return { module, children, appEvents }
}

test('spawns with a fresh positional token, reads the ready port, and backs off after an exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(console, 'warn', () => {})
  const f = fixture()
  const first = f.module.ensureOfficePreview()
  assert.equal(f.children.length, 1)
  const child = f.children[0]
  assert.equal(child.bin, '/bin/office-preview-server')
  assert.equal(child.args.length, 1, 'the token is positional')
  assert.match(child.args[0], /^[a-f0-9]{48}$/)
  assert.deepEqual(child.options.stdio, ['ignore', 'pipe', 'pipe'])
  assert.equal(child.options.env.PREVIEW_PORT, undefined, 'packaged builds let the OS pick the port')
  child.ready(54321)
  assert.deepEqual(await first, { baseUrl: 'http://127.0.0.1:54321', token: child.args[0] })
  assert.deepEqual(f.module.officePreviewEndpoint(), { baseUrl: 'http://127.0.0.1:54321', token: child.args[0] })

  child.crash(1)
  assert.equal(f.module.officePreviewEndpoint(), null)
  t.mock.timers.tick(999)
  await settle()
  assert.equal(f.children.length, 1, 'waits out the whole backoff')
  t.mock.timers.tick(1)
  await settle()
  assert.equal(f.children.length, 2)
  assert.notEqual(f.children[1].args[0], child.args[0], 'every launch gets a fresh token')
})

test('ready resets the backoff, an exit rejects the pending wait, and stop is final', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(console, 'warn', () => {})
  const f = fixture()
  const first = f.module.ensureOfficePreview()
  f.children[0].ready(40001)
  await first
  f.children[0].crash()
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(f.children.length, 2, 'ready reset the schedule to the first step')

  const waiting = f.module.ensureOfficePreview()
  f.children[1].crash()
  await assert.rejects(waiting, error => error.message === 'office_preview_unavailable')

  f.module.stopOfficePreview()
  const spawned = f.children.length
  t.mock.timers.tick(120_000)
  await settle()
  assert.equal(f.children.length, spawned, 'nothing restarts after a planned stop')
})

test('points the child at the bundled font map and disables remote fonts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-server-'))
  const bin = join(dir, 'office-preview-server')
  writeFileSync(bin, '')
  writeFileSync(join(dir, 'font_subtitution.yaml'), 'font_subtitution: {}\n')
  const f = fixture(bin)
  const first = f.module.ensureOfficePreview()
  const child = f.children[0]
  assert.equal(child.options.env.FONT_SUBSTITUTION_FILE, join(dir, 'font_subtitution.yaml'))
  assert.equal(child.options.env.DISABLE_REMOTE_FONTS, '1')
  child.ready(41000)
  await first
})

test('omits the font map env when no map is bundled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-server-'))
  const bin = join(dir, 'office-preview-server')
  writeFileSync(bin, '')
  const f = fixture(bin)
  const first = f.module.ensureOfficePreview()
  const child = f.children[0]
  assert.equal(child.options.env.FONT_SUBSTITUTION_FILE, undefined)
  assert.equal(child.options.env.DISABLE_REMOTE_FONTS, '1')
  child.ready(41001)
  await first
})

test('points the child at the bundled fonts dir when resources has one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-server-'))
  const bin = join(dir, 'office-preview-server')
  writeFileSync(bin, '')
  const resources = join(dir, 'resources')
  mkdirSync(join(resources, 'fonts'), { recursive: true })
  const f = fixture(bin, { resources })
  const first = f.module.ensureOfficePreview()
  const child = f.children[0]
  assert.equal(child.options.env.FONT_BUNDLED_DIR, join(resources, 'fonts'))
  child.ready(41002)
  await first
})

test('omits the bundled fonts env when resources has none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-server-'))
  const bin = join(dir, 'office-preview-server')
  writeFileSync(bin, '')
  const f = fixture(bin, { resources: join(dir, 'resources') })
  const first = f.module.ensureOfficePreview()
  const child = f.children[0]
  assert.equal(child.options.env.FONT_BUNDLED_DIR, undefined)
  child.ready(41003)
  await first
})

test('dev builds pin the port and token so the preview page can be opened by hand', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture('/bin/office-preview-server', { packaged: false })
  const first = f.module.ensureOfficePreview()
  const child = f.children[0]
  assert.equal(child.args[0], 'monkeyai-office-preview-dev')
  assert.equal(child.options.env.PREVIEW_PORT, '18091')
  child.ready(18091)
  assert.deepEqual(await first, { baseUrl: 'http://127.0.0.1:18091', token: 'monkeyai-office-preview-dev' })
})

test('before-quit stops the supervised process', async () => {
  const f = fixture()
  const first = f.module.ensureOfficePreview()
  f.children[0].ready(40002)
  await first
  await f.appEvents.get('before-quit')()
  assert.equal(f.children[0].killed.length, 1, 'the child is asked to stop')
  assert.equal(f.module.officePreviewEndpoint(), null)
})
