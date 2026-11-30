/**
 * [INPUT]: 依赖原生桥接、已构建 helper、隔离的临时端点与可控时钟；普通桌面装配显式隔离鸿蒙依赖。
 * [OUTPUT]: 验证十语广播保留各浏览器协商的工具，同一原生连接传递首选语言及后续切换、真实进程崩溃恢复、Unicode 分块、请求归属、退避冷却和主动停用。
 * [POS]: Desktop 与 Native Messaging 的传输验收，不连接用户浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { endianness, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { BrowserService } from '../src/main/browser/service.ts'
import { NativeBrowserBridge } from '../src/main/browser/native-bridge.ts'
import { browserExtensionId } from '../src/main/browser/native-registration.ts'
import { BROWSER_PROTOCOL_VERSION, BrowserMessageReader, browserMessageFrames } from '@monkeyai/protocol/browser'
import * as protocol from '@monkeyai/protocol/browser'
import * as restartPolicy from '../src/main/restart-policy.ts'

const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const binary = process.env.MONKEYAI_TEST_BROWSER_HELPER ?? fileURLToPath(new URL(`../resources/bin/${platform}-${process.arch}/monkeyai-browser-host${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))

test('语言广播覆盖已连接的浏览器并按连接保留工具，新连接直接使用当前语言', async t => {
  const bridge = new EventEmitter()
  const received = []
  bridge.welcome = (connection, tools, { locale }) => received.push({ connection, tools, locale })
  const service = new BrowserService(bridge, () => assert.fail('语言广播无需读取账号数据'))
  t.after(() => service.close())
  const connect = (connection, tools) => bridge.emit('event', connection, {
    kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, installationId: connection, browser: 'Chrome', version: '1', tools,
  })
  const first = { connection: 'first', tools: ['browser_snapshot'] }
  const second = { connection: 'second', tools: ['browser_tabs'] }
  service.setLocale('ja-JP')
  connect(first.connection, first.tools)
  connect(second.connection, second.tools)
  assert.deepEqual(received.splice(0), [first, second].map(item => ({ ...item, locale: 'ja-JP' })))
  for (const { value: locale } of DESKTOP_LOCALES) {
    service.setLocale(locale)
    service.setLocale(locale)
    assert.deepEqual(received.splice(0), [first, second].map(item => ({ ...item, locale })))
  }
  bridge.emit('disconnected', 'first')
  service.setLocale('fr-FR')
  connect('reconnected', first.tools)
  assert.deepEqual(received, [{ ...second, locale: 'fr-FR' }, { connection: 'reconnected', tools: first.tools, locale: 'fr-FR' }])
})

test('real native host connects, frames large results, scopes responses and shuts down on desktop exit', { timeout: 15000 }, async t => {
  if (!existsSync(binary)) {
    assert.notEqual(process.env.MONKEYAI_REQUIRE_BROWSER, '1', 'build the browser helper before running required native tests')
    t.skip('run pnpm browser:prepare to build the native helper'); return
  }
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-native-test-'))
  const helper = join(directory, 'monkeyai-browser-host-test-' + randomUUID().slice(0, 8) + (process.platform === 'win32' ? '.exe' : ''))
  copyFileSync(binary, helper); chmodSync(helper, 0o700)
  const bridge = new NativeBrowserBridge(helper)
  await bridge.start()
  const extensionId = browserExtensionId(fileURLToPath(new URL('../../browser-extension', import.meta.url)))
  const client = spawn(helper, [`chrome-extension://${extensionId}/`], { stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(async () => { await bridge.stop(); client.kill(); rmSync(directory, { recursive: true, force: true }) })
  let buffer = Buffer.alloc(0)
  const reader = new BrowserMessageReader(), received = []
  const write = message => {
    for (const frame of browserMessageFrames(message, randomUUID())) {
      const value = Buffer.from(frame), header = Buffer.alloc(4)
      if (endianness() === 'LE') header.writeUInt32LE(value.length)
      else header.writeUInt32BE(value.length)
      client.stdin.write(Buffer.concat([header, value]))
    }
  }
  client.stderr.on('data', () => {})
  client.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = endianness() === 'LE' ? buffer.readUInt32LE() : buffer.readUInt32BE()
      if (buffer.length < length + 4) break
      const message = reader.read(JSON.parse(buffer.subarray(4, length + 4)))
      buffer = buffer.subarray(length + 4)
      if (!message) continue
      received.push(message)
      if (message.type === 'request') write({ type: 'response', id: message.id, result: { data: '中文😀'.repeat(80_000) } })
    }
  })
  const connected = once(bridge, 'connected')
  const [connectionId] = await connected
  const hello = once(bridge, 'event')
  write({ type: 'event', event: { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, installationId: 'native-test', browser: 'Fixture', version: '1' } })
  const [sender, event] = await hello
  assert.equal(sender, connectionId); assert.equal(event.installationId, 'native-test')
  bridge.welcome(connectionId, ['browser_snapshot'], { locale: 'ja-JP' })
  bridge.welcome(connectionId, ['browser_snapshot'], { locale: 'ar' })
  const result = await bridge.request(connectionId, { kind: 'pause', grantId: 'grant' })
  assert.equal(result.data, '中文😀'.repeat(80_000))
  assert.deepEqual(received.filter(message => message.type === 'welcome').map(message => [message.connectionId, message.locale, message.tools]), [
    [connectionId, 'ja-JP', ['browser_snapshot']],
    [connectionId, 'ar', ['browser_snapshot']],
  ])
  await assert.rejects(bridge.request('wrong-connection', { kind: 'pause', grantId: 'grant' }), /browser_disconnected/)
  const exited = once(client, 'exit')
  await bridge.stop()
  await exited
})

test('a real helper crash is restarted and accepts a new native messaging connection', { timeout: 15000 }, async t => {
  if (!existsSync(binary)) {
    assert.notEqual(process.env.MONKEYAI_REQUIRE_BROWSER, '1', 'build the browser helper before running required native tests')
    t.skip('run pnpm browser:prepare to build the native helper'); return
  }
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-native-restart-'))
  const helper = join(directory, 'monkeyai-browser-host-test-' + randomUUID().slice(0, 8) + (process.platform === 'win32' ? '.exe' : ''))
  copyFileSync(binary, helper); chmodSync(helper, 0o700)
  const bridge = new NativeBrowserBridge(helper), clients = []
  t.after(async () => { await bridge.stop(); for (const client of clients) client.kill(); rmSync(directory, { recursive: true, force: true }) })
  const extensionId = browserExtensionId(fileURLToPath(new URL('../../browser-extension', import.meta.url)))
  const connect = () => {
    const client = spawn(helper, [`chrome-extension://${extensionId}/`], { stdio: ['pipe', 'pipe', 'pipe'] })
    client.stderr.on('data', () => {}); client.stdout.on('data', () => {})
    clients.push(client)
    return client
  }
  await bridge.start()
  const firstConnected = once(bridge, 'connected')
  const first = connect(), [firstId] = await firstConnected
  const oldPID = bridge.child.pid
  const unavailable = once(bridge, 'unavailable'), restored = once(bridge, 'ready'), oldDisconnected = once(first, 'exit')
  process.kill(oldPID, 'SIGKILL')
  await unavailable
  // Electron keeps its loop alive; this isolated Node test otherwise has only
  // the deliberately unref'ed retry timer after both native processes exit.
  bridge.retryTimer.ref()
  await oldDisconnected; await restored
  assert.notEqual(bridge.child.pid, oldPID)
  const secondConnected = once(bridge, 'connected')
  const second = connect(), [secondId] = await secondConnected
  assert.notEqual(secondId, firstId)
  const disconnected = once(second, 'exit')
  await bridge.stop(); await disconnected
  assert.equal(bridge.child, null)
  assert.equal(bridge.retryTimer, null)
})

const require = createRequire(import.meta.url)
const ts = require('typescript')
function loadModule(url, dependencies) {
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', '__dirname', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module, dirname(fileURLToPath(url)))
  return module.exports
}
function supervision(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const children = [], ready = [], unavailable = []
  let synchronousFailure = false
  const { NativeBrowserBridge: Bridge } = loadModule(new URL('../src/main/browser/native-bridge.ts', import.meta.url), {
    '@monkeyai/protocol/browser': protocol,
    '../restart-policy.ts': restartPolicy,
    'node:child_process': { spawn: () => {
      if (synchronousFailure) { synchronousFailure = false; throw new Error('spawn failed') }
      const child = new EventEmitter()
      Object.assign(child, { pid: children.length + 1, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), signals: [], ended: false, ignoreStop: false })
      child.exit = (code = 1) => { if (child.ended) return; child.ended = true; child.emit('exit', code); child.emit('close', code) }
      child.kill = signal => { child.signals.push(signal); child.exit(); return true }
      child.stdin.on('finish', () => { if (!child.ignoreStop) child.exit(0) })
      children.push(child)
      return child
    } },
  })
  const bridge = new Bridge('test-helper')
  bridge.on('ready', () => ready.push(bridge.version))
  bridge.on('unavailable', reason => unavailable.push(reason))
  const frame = (child, event) => {
    const body = Buffer.from(JSON.stringify(event)), header = Buffer.alloc(4)
    if (endianness() === 'LE') header.writeUInt32LE(body.length)
    else header.writeUInt32BE(body.length)
    child.stdout.emit('data', Buffer.concat([header, body]))
  }
  const healthy = child => frame(child ?? children.at(-1), { type: 'ready', protocol: BROWSER_PROTOCOL_VERSION, version: 'fixture' })
  t.after(async () => { const stopped = bridge.stop(); children.at(-1)?.exit(0); await stopped })
  return { bridge, children, ready, unavailable, frame, healthy, failSpawn: () => { synchronousFailure = true } }
}

test('desktop status follows automatic readiness and failure events rather than stale start promises', async () => {
  const app = new EventEmitter(), handlers = new Map(), changes = []
  Object.assign(app, { isPackaged: false, getPath: () => '/unused', getLocale: () => 'zh-CN', getVersion: () => '1.0.0' })
  let bridge, service, rejectStart
  class Bridge extends EventEmitter {
    constructor() { super(); bridge = this }
    start() { return new Promise((_resolve, reject) => { rejectStart = reject }) }
    async stop() {}
    version = 'fixture'
  }
  class Service extends EventEmitter {
    constructor() { super(); service = this }
    async start() {}
    async close() {}
    setLocale() {}
    listConnections() { return [] }
    runtimeClosed() {}
    instance = 'fixture-instance'
    hostDescriptor = {}
  }
  const { setupBrowserControl } = loadModule(new URL('../src/main/browser/setup.ts', import.meta.url), {
    electron: { app },
    '@monkeyai/protocol/browser': protocol,
    '../accounts': { currentAccount: () => null, profileDir: () => '/unused' },
    '../logging': { writeLog() {} },
    '../ipc': { handle: (name, _parse, run) => handlers.set(name, run), liveWindows: () => [{ webContents: { send: (_channel, value) => changes.push(value) } }] },
    '../paths': { resourcesDir: '/unused' },
    '../prefs': { onPrefsChanged() {}, readPrefs: () => ({}) },
    './native-bridge': { NativeBrowserBridge: Bridge },
    './appimage-extension': { appImageExtensionDirectory: () => '/unused', publishAppImageExtension() {} },
    './harmony-bridge': {},
    '../ohos-file-access': {},
    './service': { BrowserService: Service },
    './research': { BrowserResearch: class { close() {} } },
    './embedded': { EmbeddedBrowser: class {} },
    './permissions': { forgetBrowserPermissions() {} },
    './operations': { BrowserOperationStore: class {} },
    './native-registration': { browserExtensionId: () => 'a'.repeat(32), browserHostRegistered: () => false, hasBrowserHostRegistration: () => false },
  })
  setupBrowserControl(false)
  assert.equal(bridge, undefined, 'a disabled host must not construct the helper')
  assert.equal(service, undefined, 'a disabled host must not start MCP services')
  assert.deepEqual([...handlers.keys()], ['browser-control:status'])
  assert.equal(handlers.get('browser-control:status')().reason, 'host_unavailable')
  assert.equal(app.listenerCount('before-quit'), 0)
  handlers.clear()
  setupBrowserControl()
  const status = handlers.get('browser-control:status')
  assert.equal(status().available, false)
  assert.equal(status().builtinAvailable, true, 'built-in pages do not depend on the helper')
  bridge.emit('ready')
  assert.equal(status().available, true)
  bridge.emit('unavailable', 'native_host_unavailable')
  assert.equal(status().available, false)
  assert.equal(status().reason, 'native_host_unavailable')
  assert.equal(status().builtinAvailable, true)
  bridge.emit('ready')
  assert.equal(status().available, true)
  assert.equal(status().reason, undefined)
  rejectStart(new Error('cancelled'))
  await Promise.resolve()
  assert.equal(status().available, true, 'an old start failure cannot hide a recovered helper')
  service.emit('connectionError', 'browser_disconnected')
  bridge.emit('ready')
  assert.equal(status().reason, undefined)
  bridge.emit('unavailable', 'version_mismatch')
  assert.equal(status().reason, 'version_mismatch')
  assert.ok(changes.every((state, index) => index === 0 || state.stateVersion > changes[index - 1].stateVersion))
  app.emit('before-quit')
})

test('an unexpected exit restarts once, clears old connections and never replays a pending operation', async t => {
  const f = supervision(t)
  const started = f.bridge.start()
  assert.equal(f.bridge.start(), started, 'concurrent starts share one process')
  f.healthy(); await started
  const connectionId = 'a'.repeat(32)
  f.frame(f.children[0], { type: 'connect', connectionId })
  const request = f.bridge.request(connectionId, { kind: 'execute', operationId: 'possibly-dispatched' })
  const rejected = assert.rejects(request, error => error.message === 'browser_disconnected' && error.uncertain === true)
  f.children[0].exit()
  await rejected
  assert.equal(f.bridge.version, '')
  assert.equal(f.unavailable.length, 1, 'exit and close must not schedule two retries')
  t.mock.timers.tick(999)
  assert.equal(f.children.length, 1)
  t.mock.timers.tick(1)
  assert.equal(f.children.length, 2)
  f.healthy()
  assert.deepEqual(f.ready, ['fixture', 'fixture'])
  assert.equal(f.children[1].stdin.readableLength, 0, 'the previous request is not replayed')
  await assert.rejects(f.bridge.request(connectionId, { kind: 'pause', grantId: 'old' }), /browser_disconnected/)
})

test('ready-then-crash loops back off, cool down after five failures and reset only after stable uptime', async t => {
  const f = supervision(t)
  const started = f.bridge.start(); f.healthy(); await started
  for (const delay of [1000, 2000, 4000, 8000, 60_000]) {
    const before = f.children.length
    f.children.at(-1).exit()
    t.mock.timers.tick(delay - 1)
    assert.equal(f.children.length, before)
    t.mock.timers.tick(1)
    assert.equal(f.children.length, before + 1)
    f.healthy()
  }
  t.mock.timers.tick(30_000)
  const before = f.children.length
  f.children.at(-1).exit()
  t.mock.timers.tick(999)
  assert.equal(f.children.length, before)
  t.mock.timers.tick(1)
  assert.equal(f.children.length, before + 1, 'stable uptime resets the backoff')
  f.healthy()
})

test('spawn errors without an exit event are retried after close', async t => {
  const f = supervision(t)
  const failed = assert.rejects(f.bridge.start(), /native_host_unavailable/)
  const first = f.children[0]
  first.pid = undefined
  first.emit('error', new Error('ENOENT'))
  first.emit('close', -2)
  await failed
  t.mock.timers.tick(1000)
  assert.equal(f.children.length, 2)
  f.healthy()
})

test('a synchronous spawn failure does not leave a stale startup promise', async t => {
  const f = supervision(t)
  f.failSpawn()
  await assert.rejects(f.bridge.start(), /native_host_unavailable/)
  assert.equal(f.unavailable.length, 1)
  t.mock.timers.tick(1000)
  assert.equal(f.children.length, 1)
  f.healthy()
  await f.bridge.start()
})

test('a handshake timeout kills the old helper before restarting', async t => {
  const f = supervision(t)
  const failed = assert.rejects(f.bridge.start(), /native_host_start_timeout/)
  t.mock.timers.tick(5000)
  await failed
  assert.deepEqual(f.children[0].signals, ['SIGKILL'])
  t.mock.timers.tick(1000)
  assert.equal(f.children.length, 2)
  f.healthy()
})

test('incompatible protocol versions are not restarted automatically', async t => {
  const f = supervision(t)
  const failed = assert.rejects(f.bridge.start(), /version_mismatch/)
  f.frame(f.children[0], { type: 'ready', protocol: 9999 })
  await failed
  assert.deepEqual(f.unavailable, ['version_mismatch'])
  t.mock.timers.tick(120_000)
  assert.equal(f.children.length, 1)
  const manual = f.bridge.start(); f.healthy(); await manual
  assert.equal(f.children.length, 2, 'an explicit reconnect can retry after repair')
})

test('manual reconnect cancels the scheduled retry without spawning a duplicate helper', async t => {
  const f = supervision(t)
  const started = f.bridge.start(); f.healthy(); await started
  f.children[0].exit()
  const manual = f.bridge.start(); f.healthy(); await manual
  t.mock.timers.tick(60_000)
  assert.equal(f.children.length, 2)
})

test('intentional stop cancels a pending retry and explicit start can enable supervision again', async t => {
  const f = supervision(t)
  const started = f.bridge.start(); f.healthy(); await started
  f.children[0].exit()
  await f.bridge.stop()
  t.mock.timers.tick(120_000)
  assert.equal(f.children.length, 1)
  const manual = f.bridge.start(); f.healthy(); await manual
  await f.bridge.stop()
  t.mock.timers.tick(120_000)
  assert.equal(f.children.length, 2, 'a clean exit must not restart')
})

test('stopping during startup rejects the handshake and ignores late ready messages', async t => {
  const f = supervision(t)
  const failed = assert.rejects(f.bridge.start(), /cancelled/)
  await f.bridge.stop(); await failed
  f.healthy(f.children[0])
  t.mock.timers.tick(120_000)
  assert.equal(f.ready.length, 0)
  assert.equal(f.unavailable.length, 0)
  assert.equal(f.children.length, 1)
})

test('start during stop waits for termination, and a later stop cancels queued starts', async t => {
  const f = supervision(t)
  const started = f.bridge.start(); f.healthy(); await started
  f.children[0].ignoreStop = true
  const stopping = f.bridge.stop()
  const next = f.bridge.start()
  assert.equal(f.children.length, 1)
  t.mock.timers.tick(500)
  await stopping
  await Promise.resolve()
  assert.deepEqual(f.children[0].signals, ['SIGKILL'])
  assert.equal(f.children.length, 2)
  f.healthy(); await next
  f.children[1].ignoreStop = true
  const stoppedAgain = f.bridge.stop()
  const cancelled = assert.rejects(f.bridge.start(), /cancelled/)
  f.bridge.stop()
  t.mock.timers.tick(500)
  await stoppedAgain; await cancelled
  t.mock.timers.tick(120_000)
  assert.equal(f.children.length, 2, 'a newer stop must not be undone by an earlier start')
})
