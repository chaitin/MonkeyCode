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

const HTTP = { port: 52011, token: 'secret' }

// 用替身 utilityProcess 驱动真实的 runtime.ts：崩溃、ready、SIGTERM 与强杀都由测试触发。
function fixture(t, { killExits = true, handoff = null } = {}) {
  let account = { id: userId, user: { id: userId, name: 'User' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' }
  const children = [], handlers = new Map(), released = [], capability = { requests: [], connects: [], answer: async () => ({}) }
  let logoutHook = async () => false
  let credentialsHook = async () => false
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    messages = []
    killed = false
    pid = 4000 + children.length
    postMessage(value) { this.messages.push(value) }
    kill() { this.killed = true; if (killExits) queueMicrotask(() => this.emit('exit', 0)); return true }
    ready(http = HTTP) { this.emit('message', { type: 'ready', ...(http === null ? {} : { http }) }) }
    crash(code = 1) { this.emit('exit', code) }
  }
  // IPC 只接受主窗口主 frame：连接请求带上主窗口的 webContents
  const webContents = { mainFrame: { isDestroyed: () => false }, isDestroyed: () => false, postMessage: () => {}, send: () => {} }
  const window = { isDestroyed: () => false, webContents }
  const electron = {
    app: { isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: () => {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
    utilityProcess: { fork: (_entry, args) => { const child = new Child(); child.args = args; children.push(child); return child } },
  }
  const accounts = {
    currentAccount: () => account, profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key',
    credentialHandoff: () => handoff && { credentials: handoff, release: () => released.push(handoff) },
    setAccountChangeListener: () => {}, setBeforeAccountUpdate: () => {}, setLogoutHook: fn => { logoutHook = fn }, setCredentialsHook: fn => { credentialsHook = fn },
  }
  // main 的能力连接：记下 runtime 地址、它发的请求，并能替 runtime 推会话删除
  class CapabilityHost {
    constructor(options) { capability.options = options }
    connect(endpoint) { capability.endpoint = endpoint; capability.connects.push(endpoint) }
    disconnect() { capability.endpoint = null }
    refresh() {}
    request(method, params) { capability.requests.push({ method, params }); return capability.answer(method, params) }
  }
  const runtime = loadModule(join(desktop, 'runtime.ts'), { electron, '@monkeyai/runtime?modulePath': { default: 'runtime-entry' }, './accounts': accounts, './browser/setup': { activateBrowserRuntime: async () => undefined, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, '@monkeyai/capability-kit': { CapabilityHost }, './paths': { resourcesDir: '/unused' }, './runtime-debug': { runtimeDebugArguments: () => [] }, './logging': { runtimeOutputLogger: () => ({ write() {}, flush() {} }) }, './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) })
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  const endpoint = () => handlers.get('runtime:endpoint')({ sender: webContents, senderFrame: webContents.mainFrame })
  return { runtime, children, endpoint, released, capability, logoutHook: () => logoutHook(), credentialsHook: (...args) => credentialsHook(...args), logout: () => { account = null } }
}

test('unexpected exits back off exponentially, ready resets the schedule, and waiting connections fail fast', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t)
  await f.runtime.syncRuntimeToAccount()
  assert.equal(f.children.length, 1)
  const waiting = f.endpoint()
  await settle()
  f.children[0].crash()
  await assert.rejects(waiting, error => error.message === 'runtime_exited')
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
  await assert.rejects(f.endpoint(), error => error.message === 'runtime_failed')
  await assert.rejects(f.endpoint(), error => error.message === 'runtime_failed')
  assert.equal(f.children.length, RESTART_FAILURE_LIMIT, 'the circuit does not spawn anything')
  t.mock.timers.tick(RESTART_COOLDOWN_MS)
  assert.equal(f.runtime.runtimeFailed(), false)
  const pending = f.endpoint()
  await settle()
  assert.equal(f.children.length, RESTART_FAILURE_LIMIT + 1, 'one attempt is allowed after the cooldown')
  f.children.at(-1).ready()
  assert.deepEqual(await pending, { httpBase: 'http://127.0.0.1:52011', token: 'secret' })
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
  const waiting = f.endpoint()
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
  assert.deepEqual(f.capability.endpoint, endpoint, 'main connects to it as a capability client')
  // 崩溃后的替代进程给出新地址；旧进程迟到的 ready 不算数
  f.children[0].crash()
  assert.equal(f.capability.endpoint, null)
  const replaced = f.endpoint()
  await settle()
  t.mock.timers.tick(1000)
  await settle()
  f.children[0].emit('message', { type: 'ready', http: { port: 52012, token: 'stale' } })
  f.children[1].ready({ port: 52013, token: 'fresh' })
  assert.deepEqual(await replaced, { httpBase: 'http://127.0.0.1:52013', token: 'fresh' })
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  await assert.rejects(f.endpoint(), error => error.message === 'no_active_account')
})

test('a runtime that reports no usable HTTP surface is killed and treated as a crash', async t => {
  const killed = []
  const original = process.kill
  process.kill = (pid, signal) => { killed.push([pid, signal]); return true }
  t.after(() => { process.kill = original })
  t.mock.method(console, 'error', () => {})
  for (const http of [null, { port: 0, token: 'x' }, { port: 65536, token: 'x' }, { port: 52011.5, token: 'x' }, { port: '52011', token: 'x' }, { port: 52011, token: '' }, { port: 52011 }, 'http://127.0.0.1:52011']) {
    const f = fixture(t)
    await f.runtime.syncRuntimeToAccount()
    const pending = f.endpoint()
    await settle()
    f.children[0].ready(http)
    assert.deepEqual(killed.at(-1), [f.children[0].pid, 'SIGKILL'], JSON.stringify(http))
    assert.notEqual(f.runtime.runtimeStatus(), 'ready')
    f.children[0].crash(null)
    await assert.rejects(pending, error => error.message === 'runtime_exited')
    assert.deepEqual(f.capability.connects, [], 'main never connects to it')
  }
})

test('credentials handed over at init are released only once the runtime reports ready', async t => {
  const credentials = { server: 'https://server.invalid', tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: '2099-01-01T00:00:00.000Z' } }
  const f = fixture(t, { handoff: credentials })
  await f.runtime.syncRuntimeToAccount()
  const init = f.children[0].messages[0]
  assert.equal(init.type, 'init')
  assert.deepEqual(init.credentials, credentials)
  assert.equal('gatewayKey' in init, false)
  assert.deepEqual(f.released, [], 'the host keeps its copy until the runtime has saved its own')
  f.children[0].crash()
  assert.deepEqual(f.released, [])
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const restarted = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1000)
  await restarted
  assert.deepEqual(f.children[1].messages[0].credentials, credentials, 'a crash before ready hands the same credentials over again')
  f.children[1].ready()
  assert.deepEqual(f.released, [credentials])
})

test('logout asks the ready runtime to revoke its credentials over ACP, stops one that is not ready, and never hangs on it', async t => {
  const f = fixture(t)
  assert.equal(await f.logoutHook(), false, 'no runtime, nothing to ask')
  assert.deepEqual(f.capability.requests, [])
  await f.runtime.syncRuntimeToAccount()
  // 还在启动：停掉它，让 main 自己撤销；它起来后不能再把凭据写回去
  assert.equal(await f.logoutHook(), false)
  assert.equal(f.children[0].killed, true)
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  await f.runtime.syncRuntimeToAccount()
  f.children[1].ready()
  assert.equal(await f.logoutHook(), true)
  assert.deepEqual(f.capability.requests, [{ method: '_monkeyai/auth/logout', params: {} }])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'warn', () => {})
  f.capability.answer = () => new Promise(() => {})
  const stuck = f.logoutHook()
  await settle()
  t.mock.timers.tick(10_000)
  assert.equal(await stuck, false, 'a timeout is not a confirmation')
  f.capability.answer = async () => { throw new Error('runtime gone') }
  assert.equal(await f.logoutHook(), false)
})

test('a re-login hands new tokens to the ready runtime of the same account without a restart', async t => {
  const f = fixture(t)
  const credentials = { server: 'https://server.invalid', tokens: { accessToken: 'new-access', refreshToken: 'new-refresh', expiresAt: '2099-01-01T00:00:00.000Z' } }
  assert.equal(await f.credentialsHook(userId, credentials), false, 'no runtime yet')
  await f.runtime.syncRuntimeToAccount()
  assert.equal(await f.credentialsHook(userId, credentials), false, 'not ready yet')
  f.children[0].ready()
  assert.equal(await f.credentialsHook(userId, credentials), true)
  assert.deepEqual(f.capability.requests, [{ method: '_monkeyai/auth/credentials', params: credentials }])
  assert.equal(await f.credentialsHook('someone-else', credentials), false, 'another account cannot use this runtime')
  t.mock.method(console, 'warn', () => {})
  f.capability.answer = async () => { throw new Error('server_mismatch') }
  assert.equal(await f.credentialsHook(userId, credentials), false)
  assert.equal(f.children.length, 1, 'no restart happened here; the caller decides')
})

test('sessions deleted in the runtime are reported with the account they belong to', async t => {
  const f = fixture(t)
  const deleted = []
  f.runtime.setSessionDeletedListener((accountId, sessionId) => deleted.push([accountId, sessionId]))
  f.capability.options.onSessionDeleted('before-start')
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  f.capability.options.onSessionDeleted('session-1')
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  f.capability.options.onSessionDeleted('after-stop')
  assert.deepEqual(deleted, [[userId, 'session-1']])
})
