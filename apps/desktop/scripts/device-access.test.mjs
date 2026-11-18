/**
 * [INPUT]: 依赖真实 device-access、CapabilityHost，以及电源、IPC 和 ACP 连接替身。
 * [OUTPUT]: 验证接电待命、断网重试期间保持、暂停及身份或权限校验终止后释放、休眠恢复顺序和重连后的状态重读。
 * [POS]: 桌面电源策略回归；不修改测试机器电源设置，原生休眠效果另做真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const tick = () => new Promise(resolve => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function load(source, dependencies, platform = process.platform) {
  const code = ts.transpileModule(readFileSync(new URL(source, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }, hostProcess = Object.create(process)
  Object.defineProperty(hostProcess, 'platform', { value: platform })
  new Function('require', 'exports', 'module', 'process', code)(name => name in dependencies ? dependencies[name] : require(name), module.exports, module, hostProcess)
  return module.exports
}
const remote = (enabled, phase = enabled ? 'online' : 'disabled') => ({ phase, supported: true, device: { enabled } })

function fixture({ platform = 'darwin', onBattery = false, initial = remote(false) } = {}) {
  const app = new EventEmitter(), power = new EventEmitter(), active = new Set(), starts = [], stops = [], requests = [], logs = [], handlers = new Map()
  let changed, state = initial, powerReads = 0, failRead = false, failStart = false, windows = []
  power.isOnBatteryPower = () => { powerReads++; if (failRead) throw Error('power source unavailable'); return onBattery }
  const runtime = {
    runtimeStatus: () => 'ready',
    setDeviceRemoteChangedListener: listener => { changed = listener; listener(state) },
    localRuntimeRequest: async (_sender, method, params) => {
      if (method === M.deviceRemoteSet.name) { state = remote(params.enabled); changed(state) }
      return state
    },
    runtimeRequest: async (method, params) => { requests.push({ method, params }); return {} },
    runtimeReasonError: error => new Error(error.data?.reason ?? error.message),
  }
  const ipc = {
    flag: value => { if (typeof value !== 'boolean') throw Error('invalid_request'); return value },
    liveWindows: () => windows,
    handle: (channel, validate, handler) => handlers.set(channel, (...args) => handler({ sender: {} }, ...validate(args))),
  }
  const blocker = {
    start: type => { if (failStart) throw Error('blocker unavailable'); const id = starts.length; starts.push(type); active.add(id); return id },
    stop: id => { stops.push(id); return active.delete(id) },
  }
  load('../src/main/device-access.ts', { electron: { app, powerMonitor: power, powerSaveBlocker: blocker }, './runtime': runtime, './ipc': ipc, './logging': { writeLog: (...args) => logs.push(args) } }, platform).setupDeviceAccess()
  return {
    app, power, active, starts, stops, requests, logs, handlers, runtime,
    changed: next => { state = next; changed(next) },
    battery: value => { onBattery = value }, powerReads: () => powerReads,
    failRead: value => { failRead = value }, failStart: value => { failStart = value },
    windows: value => { windows = value },
  }
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: restored access stays awake without a window, through disconnects, and releases on battery or disable`, async () => {
    const f = fixture({ platform, initial: remote(true, 'connecting') })
    assert.deepEqual(f.starts, ['prevent-app-suspension'])
    f.changed(remote(true, 'error'))
    f.changed(remote(true, 'online'))
    assert.equal(f.starts.length, 1, 'reconnect notifications share one blocker, including ID zero')
    f.battery(true); f.power.emit('on-battery')
    assert.equal(f.active.size, 0)
    assert.deepEqual(f.stops, [0])
    f.changed(remote(true, 'error'))
    assert.equal(f.active.size, 0)
    f.battery(false); f.power.emit('on-ac')
    assert.equal(f.active.size, 1)
    const result = await f.handlers.get('device:remote:set')(false)
    assert.equal(result.device.enabled, false)
    assert.equal(f.active.size, 0)
    assert.deepEqual(f.starts, ['prevent-app-suspension', 'prevent-app-suspension'])
  })

  test(`${platform}: battery startup, runtime invalidation and quit cannot retain or revive a blocker`, () => {
    const f = fixture({ platform, onBattery: true, initial: remote(true) })
    assert.equal(f.active.size, 0)
    f.battery(false); f.power.emit('on-ac')
    assert.equal(f.active.size, 1)
    f.changed(null)
    assert.equal(f.active.size, 0, 'stopping the runtime or switching accounts releases immediately')
    f.power.emit('on-ac')
    assert.equal(f.active.size, 0, 'power events cannot reuse a previous runtime intent')
    f.changed(remote(true))
    assert.equal(f.active.size, 1)
    f.app.emit('before-quit')
    assert.equal(f.active.size, 0)
    f.changed(remote(true)); f.power.emit('on-ac'); f.power.emit('resume')
    assert.equal(f.active.size, 0, 'late callbacks cannot keep the computer awake while quitting')
  })

  test(`${platform}: paused or denied access releases standby until the runtime resumes`, () => {
    const stopped = [
      remote(true, 'paused'),
      { ...remote(true, 'error'), reason: 'device_binding_failed', retrying: false },
      { ...remote(true, 'error'), reason: 'device_binding_failed', restoreRequired: true, retrying: true },
      ...['device_revoked', 'permission_denied', 'device_identity_required', 'device_identity_mismatch'].map(reason => ({ ...remote(true, 'error'), reason })),
    ]
    for (const status of stopped) {
      const f = fixture({ platform, initial: remote(true) })
      f.changed(status); f.power.emit('on-ac')
      assert.equal(f.active.size, 0)
      f.changed(remote(true, 'connecting'))
      assert.equal(f.active.size, 1)
      f.changed({ ...remote(true, 'error'), reason: 'device_binding_failed', retrying: true })
      assert.equal(f.active.size, 1)
    }
  })

  test(`${platform}: explicit sleep releases power immediately and preserves ordered suspend/resume requests`, async () => {
    const f = fixture({ platform, initial: remote(true) }), sleeping = deferred()
    f.runtime.runtimeRequest = async (method, params) => { f.requests.push({ method, params }); if (params.state === 'suspend') await sleeping.promise }
    f.power.emit('suspend')
    assert.equal(f.active.size, 0)
    f.changed(remote(true, 'paused')); f.power.emit('on-ac')
    assert.equal(f.active.size, 0, 'a paused service still remembers enabled but cannot reacquire during sleep')
    await settle()
    f.power.emit('resume')
    assert.equal(f.active.size, 0, 'resume waits for the runtime to leave the paused phase')
    await settle()
    assert.deepEqual(f.requests.map(value => value.params.state), ['suspend'])
    sleeping.resolve(); await settle()
    assert.deepEqual(f.requests, ['suspend', 'resume'].map(state => ({ method: M.deviceRemotePower.name, params: { state } })))
    f.changed(remote(true, 'connecting'))
    assert.equal(f.active.size, 1)
    f.power.emit('suspend'); f.battery(true); f.power.emit('resume')
    assert.equal(f.active.size, 0, 'resume rechecks power even if the battery event was missed')
  })
}

test('unavailable native power APIs release an existing request and do not break the remote switch', async () => {
  const f = fixture({ initial: remote(true) })
  f.failRead(true); f.power.emit('on-ac')
  assert.equal(f.active.size, 0)
  f.failRead(false); f.failStart(true)
  assert.equal((await f.handlers.get('device:remote:set')(true)).device.enabled, true)
  assert.equal(f.active.size, 0)
  assert.equal(f.logs.length, 2)
  f.failStart(false); f.power.emit('on-ac')
  assert.equal(f.active.size, 1)
  const sent = []
  f.windows([{ webContents: { send: channel => sent.push(channel) } }])
  f.changed(remote(false))
  assert.deepEqual(sent, ['device:remote:changed'])
  assert.throws(() => f.handlers.get('device:remote:set')('true'), /invalid_request/)
})

for (const platform of ['linux', 'ohos']) {
  test(`${platform}: unsupported power events never imply AC power and existing sleep notifications still work`, async () => {
    const f = fixture({ platform, initial: remote(true) })
    f.changed(remote(true)); f.power.emit('on-ac')
    assert.equal(f.powerReads(), 0)
    assert.equal(f.starts.length, 0)
    assert.equal(f.power.listenerCount('on-ac'), 0)
    f.power.emit('suspend'); f.power.emit('resume'); await settle()
    assert.deepEqual(f.requests.map(value => value.params.state), ['suspend', 'resume'])
  })
}

test('capability connection readiness refreshes device state after startup and reconnection, ignoring replaced connections', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const connections = [], changes = [], logs = []
  const sdk = {
    PROTOCOL_VERSION: 1, methods: { agent: { initialize: 'initialize' } },
    client: () => {
      const ready = deferred(), closed = deferred()
      const connection = { ready, end: closed.resolve, closed: closed.promise, close: closed.resolve, agent: { request: () => ready.promise } }
      const builder = { onRequest: () => builder, onNotification: () => builder, connect: () => { connections.push(connection); return connection } }
      return builder
    },
  }
  const { CapabilityHost } = load('../../../packages/capability-kit/src/host.ts', {
    '@agentclientprotocol/sdk': sdk,
    '@agentclientprotocol/sdk/experimental/ws-client': { createWebSocketStream: () => ({}) },
  })
  const host = new CapabilityHost({ name: 'test', providers: [], onSessionDeleted() {}, onDeviceRemoteChanged: () => changes.push(true), log: line => logs.push(line), WebSocket: class {} })
  t.after(() => host.disconnect())
  host.connect({ httpBase: 'http://127.0.0.1:5001', token: 'first' })
  assert.equal(changes.length, 0)
  connections[0].ready.resolve({}); await settle()
  assert.equal(changes.length, 1)
  connections[0].end(); await settle()
  t.mock.timers.tick(500)
  connections[1].ready.resolve({}); await settle()
  assert.equal(changes.length, 2, 'connection recovery rechecks changes missed while disconnected')
  host.connect({ httpBase: 'http://127.0.0.1:5002', token: 'second' })
  host.connect({ httpBase: 'http://127.0.0.1:5003', token: 'third' })
  connections[2].ready.resolve({}); await settle()
  assert.equal(changes.length, 2, 'late initialization from the previous runtime is ignored')
  connections[3].ready.resolve({}); await settle()
  assert.equal(changes.length, 3)
  assert.deepEqual(logs, [])
})
