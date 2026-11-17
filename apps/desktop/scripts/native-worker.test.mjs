/**
 * [INPUT]: 依赖真实 Electron/Node、桌面启动边界、引导源码与隔离安装目录。
 * [OUTPUT]: 验证跨 V8 字节传输、Linux 路径、启动失败及断连时挂起清理的有界退出。
 * [POS]: 原生 worker 传输回归；不需要用户账号或桌面窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { fork as nodeFork, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url), ts = require('typescript')
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
// Linux 路径夹具使用 POSIX 可执行文件；Windows 另验证原 utilityProcess 分支。
const nativeOptions = { timeout: 10_000, skip: process.platform === 'win32' }

function fixture(t, { platform = 'linux', missing = false, packaged = true, hangShutdown = false } = {}) {
  const resources = mkdtempSync(join(tmpdir(), 'monkeyai native worker-'))
  t.after(() => rmSync(resources, { recursive: true, force: true, maxRetries: 3 }))
  const appPath = join(resources, packaged ? 'app.asar' : 'app')
  const output = join(appPath + (packaged ? '.unpacked' : ''), 'out/main')
  const bin = packaged ? join(resources, 'bin') : join(appPath, `resources/bin/linux-${process.arch}`)
  mkdirSync(output, { recursive: true }); mkdirSync(bin, { recursive: true })
  if (!missing) symlinkSync(process.execPath, join(bin, 'monkeyai-node'), 'file')
  writeFileSync(join(output, 'native-worker-ipc.js'), compile('../src/native-worker-ipc.ts'))
  writeFileSync(join(output, 'bootstrap.cjs'), compile('../src/native-worker.ts'))
  writeFileSync(join(output, 'child.cjs'), `
${hangShutdown ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" : ''}
process.parentPort.on('message', ({ data }) => process.parentPort.postMessage({ data, electron: process.versions.electron, marker: process.env.WORKER_MARKER, injected: ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'ELECTRON_RUN_AS_NODE'].filter(key => process.env[key]) }))
`)
  const module = { exports: {} }, children = [], launches = [], utility = [], logs = []
  const env = { ...process.env, WORKER_MARKER: 'preserved', NODE_OPTIONS: '--not-a-node-option', NODE_PATH: '/bad/modules', LD_PRELOAD: '/bad/lib.so', LD_LIBRARY_PATH: '/bad/libs', ELECTRON_RUN_AS_NODE: '1' }
  runInNewContext(compile('../src/main/native-worker.ts'), {
    module, exports: module.exports, process: { platform, arch: process.arch, resourcesPath: resources, env },
    require: id => {
      if (id === 'electron') return { app: { isPackaged: packaged, getAppPath: () => appPath }, utilityProcess: { fork: (...args) => { utility.push(args); return 'utility' } } }
      if (id.endsWith('?modulePath')) return join(appPath, 'out/main/bootstrap.cjs')
      if (id === '../native-worker-ipc') return require(join(output, 'native-worker-ipc.js'))
      if (id === 'node:child_process') return { fork: (...args) => { launches.push(args); const child = nodeFork(...args); children.push(child); return child } }
      return require(id)
    },
  })
  t.after(() => { for (const child of children) child.kill('SIGKILL') })
  return { children, utility, launches, logs, appPath, output, resources, start: () => module.exports.forkNativeWorker(join(appPath, 'out/main/child.cjs'), 'test-image', line => logs.push(line)) }
}

for (const packaged of [true, false]) test(`Linux ${packaged ? 'installed' : 'development'} worker uses independent Node and preserves binary IPC`, nativeOptions, async t => {
  const f = fixture(t, { packaged }), child = f.start()
  const reply = once(child, 'message')
  const data = { bytes: new Uint8Array([0, 128, 255]), buffer: Buffer.from('image') }
  child.postMessage(data)
  const [message] = await reply
  assert.deepEqual(message.data, data)
  assert.equal(message.electron, undefined)
  assert.equal(message.marker, 'preserved')
  assert.deepEqual(message.injected, [])
  assert.equal(f.utility.length, 0)
  assert.deepEqual(Array.from(f.launches[0][2].execArgv), [])
  const exited = once(child, 'exit')
  child.kill(); await exited
  assert.equal(child.pid, undefined)
})

test('missing Node reports one exit without crashing the host or falling back to Electron', nativeOptions, async t => {
  const f = fixture(t, { missing: true }), child = f.start()
  let exits = 0
  child.on('exit', () => exits++)
  const exited = once(child, 'exit')
  child.postMessage({ type: 'init' })
  assert.equal((await exited)[0], -1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(exits, 1)
  assert.equal(f.utility.length, 0)
  assert.ok(f.logs.some(line => /ENOENT/.test(line)))
})

test('host IPC disconnect terminates the independent Node worker', nativeOptions, async t => {
  const f = fixture(t), child = f.start(), ready = once(child, 'message')
  child.postMessage('ready'); await ready
  const exited = once(child, 'exit')
  f.children[0].disconnect()
  await exited
  assert.equal(child.pid, undefined)
})

test('invalid transport data retires the child without escaping into the host', nativeOptions, async t => {
  const f = fixture(t)
  writeFileSync(join(f.output, 'child.cjs'), `process.parentPort.on('message', () => process.send(['object', [[42, 'invalid key']]]))`)
  const child = f.start(), exited = once(child, 'exit')
  let messages = 0
  child.on('message', () => messages++)
  child.postMessage('ready')
  await exited
  assert.equal(messages, 0)
  assert.ok(f.logs.some(line => line.includes('native_worker_message_invalid')))
})

test('host IPC disconnect bounds a worker whose graceful shutdown hangs', nativeOptions, async t => {
  const f = fixture(t, { hangShutdown: true }), child = f.start(), ready = once(child, 'message')
  child.postMessage('ready'); await ready
  const exited = once(f.children[0], 'exit', { signal: AbortSignal.timeout(5_000) })
  f.children[0].disconnect()
  await exited
  assert.equal(child.pid, undefined)
})

test('real Electron and standalone Node exchange binary messages across V8 versions', nativeOptions, t => {
  const f = fixture(t)
  // ---- Electron 的 V8 与官方 Node 不同；两端都用 Node 无法覆盖此边界 ----
  const source = `
const assert = require('node:assert/strict')
const { runInNewContext } = require('node:vm')
const { fork } = require('node:child_process')
const module = { exports: {} }, children = []
runInNewContext(${JSON.stringify(compile('../src/main/native-worker.ts'))}, {
  module, exports: module.exports,
  process: { platform: 'linux', arch: process.arch, resourcesPath: ${JSON.stringify(f.resources)}, env: process.env },
  require: id => {
    if (id === 'electron') return { app: { isPackaged: true, getAppPath: () => ${JSON.stringify(f.appPath)} } }
    if (id.endsWith('?modulePath')) return ${JSON.stringify(join(f.appPath, 'out/main/bootstrap.cjs'))}
    if (id === '../native-worker-ipc') return require(${JSON.stringify(join(f.output, 'native-worker-ipc.js'))})
    if (id === 'node:child_process') return { fork: (...args) => { const child = fork(...args); children.push(child); return child } }
    return require(id)
  },
})
const timer = setTimeout(() => { for (const child of children) child.kill('SIGKILL'); process.exit(2) }, 5000)
const child = module.exports.forkNativeWorker(${JSON.stringify(join(f.appPath, 'out/main/child.cjs'))}, 'cross-v8', console.error)
child.stderr.pipe(process.stderr)
const bytes = new Uint8Array([0, 128, 255]), data = { bytes, buffer: Buffer.alloc(1024 * 1024, 254), nested: [bytes.subarray(1), null, undefined], marker: ['buffer', 'ordinary user data'], object: JSON.parse('{"__proto__":"data"}') }
let received = false
child.on('exit', () => { clearTimeout(timer); if (!received) process.exitCode = 1 })
child.on('message', reply => {
  try { assert.deepEqual(reply.data, data); assert.equal(reply.electron, undefined); received = true }
  finally { child.kill() }
})
child.postMessage(data)
`
  const result = spawnSync(electronBinary(), ['-e', source], { env: { ...electronEnvironment(), ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 8_000 })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
})

test('other platforms retain the utility process transport', t => {
  for (const platform of ['darwin', 'win32', 'ohos']) {
    const f = fixture(t, { platform, missing: true })
    assert.equal(f.start(), 'utility')
    assert.equal(f.children.length, 0)
    assert.equal(f.utility[0][2].serviceName, 'test-image')
  }
})
