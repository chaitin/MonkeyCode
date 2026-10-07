import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RESTART_COOLDOWN_MS, RESTART_FAILURE_LIMIT } from '../src/main/restart-policy.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const tick = () => new Promise(resolve => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

// 用替身 utilityProcess 驱动真实的 runtime.ts：崩溃、ready、SIGTERM 与强杀都由测试触发。
function fixture(t, { killExits = true } = {}) {
  let account = { id: userId, user: { id: userId, name: 'User' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' }
  const children = [], handlers = new Map(), sent = []
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    messages = []
    killed = false
    pid = 4000 + children.length
    postMessage(value) { this.messages.push(value) }
    kill() { this.killed = true; if (killExits) queueMicrotask(() => this.emit('exit', 0)); return true }
    ready(http) { this.emit('message', { type: 'ready', ...(http === undefined ? {} : { http }) }) }
    crash(code = 1) { this.emit('exit', code) }
  }
  // IPC 只接受主窗口主 frame：连接请求带上主窗口的 webContents
  const webContents = { mainFrame: { isDestroyed: () => false }, isDestroyed: () => false, postMessage: () => {}, send: channel => sent.push(channel) }
  const window = { isDestroyed: () => false, webContents }
  const electron = {
    app: { isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: () => {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
    utilityProcess: { fork: (_entry, args) => { const child = new Child(); child.args = args; children.push(child); return child } },
    MessageChannelMain: class { port1 = {}; port2 = {} },
  }
  const accounts = { currentAccount: () => account, profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key', getGatewayKey: () => null, setAccountChangeListener: () => {}, setBeforeAccountUpdate: () => {}, setLogoutHook: () => {} }
  const runtime = loadModule(join(desktop, 'runtime.ts'), { electron, '@monkeyai/runtime?modulePath': { default: 'runtime-entry' }, './accounts': accounts, './browser/setup': { activateBrowserRuntime: async () => undefined, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, './capabilities/host': { CapabilityHost: class { connect() {} disconnect() {} refresh() {} } }, './paths': { resourcesDir: '/unused' }, './runtime-debug': { runtimeDebugArguments: () => [] }, './logging': { runtimeOutputLogger: () => ({ write() {}, flush() {} }) }, './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) })
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  const connect = () => handlers.get('acp:connect')({ sender: webContents, senderFrame: webContents.mainFrame }, 'request-1')
  const endpoint = () => handlers.get('runtime:endpoint')({ sender: webContents, senderFrame: webContents.mainFrame })
  return { runtime, children, sent, connect, endpoint, logout: () => { account = null } }
}

test('unexpected exits back off exponentially, ready resets the schedule, and waiting connections fail fast', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t)
  await f.runtime.syncRuntimeToAccount()
  assert.equal(f.children.length, 1)
  const waiting = f.connect()
  await settle()
  f.children[0].crash()
  await assert.rejects(waiting, error => error.message === 'runtime_exited')
  assert.deepEqual(f.sent, ['acp:closed'])
  assert.equal(f.runtime.runtimeStatus(), 'exited')
  // 第一次失败：等 1s 再拉起
  const second = f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.children.length, 1)
  t.mock.timers.tick(999)
  await settle()
  assert.equal(f.children.length, 1, 'the replacement waits for the whole backoff')
  t.mock.timers.tick(1)
  await second
  assert.equal(f.children.length, 2)
  f.children[1].crash()
  // 第二次失败：2s
  const third = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1999)
  await settle()
  assert.equal(f.children.length, 2)
  t.mock.timers.tick(1)
  await third
  assert.equal(f.children.length, 3)
  // ready 清零：之后的崩溃从 1s 重新开始
  f.children[2].ready()
  assert.equal(f.runtime.runtimeStatus(), 'ready')
  f.children[2].crash()
  const fourth = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1000)
  await fourth
  assert.equal(f.children.length, 4)
  assert.equal(f.runtime.runtimeFailed(), false)
})

test('five consecutive failures trip the circuit: connections fail with runtime_failed until the cooldown ends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t)
  for (let i = 0; i < RESTART_FAILURE_LIMIT; i++) {
    const started = f.runtime.syncRuntimeToAccount()
    await settle()
    t.mock.timers.tick(30_000)
    await started
    assert.equal(f.children.length, i + 1)
    f.children[i].crash()
  }
  assert.equal(f.runtime.runtimeFailed(), true)
  await assert.rejects(f.connect(), error => error.message === 'runtime_failed')
  await assert.rejects(f.connect(), error => error.message === 'runtime_failed')
  assert.equal(f.children.length, RESTART_FAILURE_LIMIT, 'the circuit does not spawn anything')
  t.mock.timers.tick(RESTART_COOLDOWN_MS)
  assert.equal(f.runtime.runtimeFailed(), false)
  const pending = f.connect()
  await settle()
  assert.equal(f.children.length, RESTART_FAILURE_LIMIT + 1, 'one attempt is allowed after the cooldown')
  f.children.at(-1).ready()
  await pending
  assert.deepEqual(f.children.at(-1).messages.at(-1), { type: 'acp' })
})

test('a runtime that ignores SIGTERM is killed after the grace period, and stop resolves even without an exit event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, { killExits: false })
  const killed = []
  const original = process.kill
  process.kill = (pid, signal) => { killed.push([pid, signal]); return true }
  t.after(() => { process.kill = original })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  f.logout()
  const stopping = f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.children[0].killed, true, 'SIGTERM goes first')
  assert.deepEqual(killed, [])
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  t.mock.timers.tick(9_999)
  await settle()
  assert.deepEqual(killed, [], 'the grace period is honoured')
  t.mock.timers.tick(1)
  await settle()
  assert.deepEqual(killed, [[f.children[0].pid, 'SIGKILL']])
  let resolved = false
  void stopping.then(() => { resolved = true })
  await settle()
  assert.equal(resolved, false, 'after the kill we still wait for exit')
  t.mock.timers.tick(3_000)
  await stopping
  assert.equal(f.children.length, 1, 'nothing new starts while the old process is being stopped')
})

test('a planned stop while a connection waits for ready rejects that connection instead of leaking it', async t => {
  const f = fixture(t)
  await f.runtime.syncRuntimeToAccount()
  const waiting = f.connect()
  await settle()
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  await assert.rejects(waiting, error => error.message === 'runtime_stopped')
  assert.equal(f.children[0].killed, true)
})

test('the page gets the HTTP surface of the ready runtime only, never a stale or malformed one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t)
  await f.runtime.syncRuntimeToAccount()
  assert.equal(f.children[0].messages[0].webOrigin, 'app://monkeyai', 'the runtime learns which page origin to admit')
  const waiting = f.endpoint()
  await settle()
  f.children[0].ready({ port: 52011, token: 'secret' })
  const endpoint = { httpBase: 'http://127.0.0.1:52011', token: 'secret' }
  assert.deepEqual(await waiting, endpoint)
  assert.deepEqual(await f.endpoint(), endpoint)
  // 崩溃后的替代进程没起 HTTP 面：页面拿到 null 退回 MessagePort，旧地址不会留下来
  f.children[0].crash()
  const replaced = f.endpoint()
  await settle()
  t.mock.timers.tick(1000)
  await settle()
  f.children[0].emit('message', { type: 'ready', http: { port: 52012, token: 'stale' } })
  f.children[1].ready()
  assert.equal(await replaced, null)
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  await assert.rejects(f.endpoint(), error => error.message === 'no_active_account')

  for (const http of [{ port: 0, token: 'x' }, { port: 65536, token: 'x' }, { port: 52011.5, token: 'x' }, { port: '52011', token: 'x' }, { port: 52011, token: '' }, { port: 52011 }, 'http://127.0.0.1:52011']) {
    const g = fixture(t)
    await g.runtime.syncRuntimeToAccount()
    const pending = g.endpoint()
    await settle()
    g.children[0].ready(http)
    assert.equal(await pending, null, JSON.stringify(http))
  }
})
