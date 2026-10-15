/**
 * [INPUT]: 依赖真实路径解析、临时界面文件与可控文件读取和等待。
 * [OUTPUT]: 验证延迟可读、持续缺失、读取异常、取消与重试时的目录边界。
 * [POS]: 界面协议恢复回归；只替换等待与 Electron 读取，不跳过路径校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as security from '../src/main/web-security.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/web-protocol.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

async function fixture(t, { wait = async () => {}, fetchFile = url => readFile(new URL(url)).then(body => new Response(body)) } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'monkeyai-web-protocol-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(await realpath(temp), 'web')
  const waits = [], logs = [], unavailable = []
  const module = { exports: {} }
  const dependencies = {
    './web-security': security,
    'node:timers/promises': { setTimeout: async (ms, _value, options) => { waits.push(ms); await wait(waits.length, root, options.signal) } },
  }
  new Function('require', 'exports', 'module', compiled)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  const serve = module.exports.createWebProtocolHandler({ webDir: root, fetchFile, log: (...args) => logs.push(args), onUnavailable: () => unavailable.push(true) })
  const request = (path = '/', options) => serve(new Request('app://monkeyai' + path, options))
  return { root, waits, logs, unavailable, serve, request }
}

test('完整界面立即返回，不等待或提示', async t => {
  const f = await fixture(t)
  await mkdir(f.root)
  await writeFile(join(f.root, 'index.html'), '<h1>ready</h1>')
  const response = await f.request('/sessions/example')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '<h1>ready</h1>')
  assert.deepEqual([f.waits, f.logs, f.unavailable], [[], [], []])
})

test('首次读取时目录不存在，文件出现后在同一请求中恢复', async t => {
  const f = await fixture(t, { wait: async (_attempt, root) => {
    await mkdir(root)
    await writeFile(join(root, 'index.html'), '<h1>ready</h1>')
  } })
  const response = await f.request()
  assert.equal(await response.text(), '<h1>ready</h1>')
  assert.equal(f.waits.length, 1)
  assert.deepEqual(f.unavailable, [])
  const diagnostic = JSON.parse(f.logs[0][1].split(': ').slice(1).join(': '))
  assert.equal(diagnostic.code, 'ENOENT')
  assert.equal(diagnostic.path, f.root)
  assert.equal(diagnostic.webDir, f.root)
  assert.match(f.logs.at(-1)[1], /web payload recovered/)
})

test('index 已可读但脚本延迟出现，同一资源请求最终成功', async t => {
  const f = await fixture(t, { wait: async (attempt, root) => {
    if (attempt !== 2) return
    await mkdir(join(root, 'assets'))
    await writeFile(join(root, 'assets/app.js'), 'ready()')
  } })
  await mkdir(f.root)
  await writeFile(join(f.root, 'index.html'), '<script src="/assets/app.js"></script>')
  const response = await f.request('/assets/app.js')
  assert.equal(await response.text(), 'ready()')
  assert.equal(f.waits.length, 2)
  assert.deepEqual(f.unavailable, [])
})

test('持续缺失在有限预算后通知宿主，404 不缓存且不泄露本地路径', async t => {
  const f = await fixture(t)
  await mkdir(f.root)
  const response = await f.request()
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(await response.text(), '')
  assert.ok(f.waits.length > 0 && f.waits.length <= 6)
  assert.ok(f.waits.reduce((sum, delay) => sum + delay, 0) <= 5_000)
  assert.deepEqual(f.unavailable, [true])
  const diagnostic = JSON.parse(f.logs.at(-1)[1].split(': ').slice(1).join(': '))
  assert.equal(diagnostic.path, join(f.root, 'index.html'))
  assert.equal(diagnostic.code, 'ENOENT')
  assert.equal(diagnostic.attempts, f.waits.length + 1)
})

test('非法来源、越界路径与可选文件缺失不触发恢复', async t => {
  const f = await fixture(t, { fetchFile: async () => assert.fail('不应读取文件') })
  await mkdir(f.root)
  for (const [url, status] of [
    ['app://attacker/assets/app.js', 403],
    ['app://monkeyai/%2e%2e%2fprivate.json', 403],
    ['app://monkeyai/assets/%00.js', 400],
    ['app://monkeyai/favicon.ico', 404],
  ]) assert.equal((await f.serve(new Request(url))).status, status)
  assert.deepEqual([f.waits, f.logs, f.unavailable], [[], [], []])
})

test('重试期间资源被换成目录外的链接，仍拒绝读取', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t, { wait: async (_attempt, root) => {
    const outside = join(root, '..', 'private.html')
    await writeFile(outside, 'private')
    await symlink(outside, join(root, 'index.html'))
  }, fetchFile: async () => assert.fail('不应读取目录外文件') })
  await mkdir(f.root)
  assert.equal((await f.request()).status, 403)
  assert.equal(f.waits.length, 1)
  assert.deepEqual(f.unavailable, [])
})

test('路径存在但文件读取暂时拒绝时重试，持续拒绝仍有恢复入口', async t => {
  let readable = false
  const f = await fixture(t, { fetchFile: async () => {
    if (!readable) throw Object.assign(new Error('access denied'), { code: 'EACCES' })
    return new Response('ready')
  } })
  await mkdir(f.root)
  await writeFile(join(f.root, 'index.html'), 'ready')
  const failed = await f.request()
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('cache-control'), 'no-store')
  assert.deepEqual(f.unavailable, [true])
  assert.match(f.logs.at(-1)[1], /EACCES/)
  readable = true
  assert.equal(await (await f.request()).text(), 'ready')
})

test('文件读取返回错误响应时释放响应体，再尝试读取', async t => {
  let reads = 0, cancelled = false
  const f = await fixture(t, { fetchFile: async () => {
    if (++reads > 1) return new Response('ready')
    return new Response(new ReadableStream({ cancel() { cancelled = true } }), { status: 404 })
  } })
  await mkdir(f.root)
  await writeFile(join(f.root, 'index.html'), 'ready')
  assert.equal(await (await f.request()).text(), 'ready')
  assert.equal(cancelled, true)
  assert.equal(f.waits.length, 1)
  assert.deepEqual(f.unavailable, [])
})

test('导航取消后停止重试，不再弹出过期错误提示', async t => {
  const controller = new AbortController()
  const f = await fixture(t, { wait: async (_attempt, _root, signal) => {
    controller.abort()
    signal.throwIfAborted()
  } })
  assert.equal((await f.request('/', { signal: controller.signal })).status, 404)
  assert.equal(f.waits.length, 1)
  assert.deepEqual(f.unavailable, [])
})
