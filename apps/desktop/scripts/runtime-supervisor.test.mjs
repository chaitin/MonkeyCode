/**
 * [INPUT]: 依赖主进程监督器、设备访问与 IPC 模块、更新宿主、真实 NSIS 更新器及平台与进程替身。
 * [OUTPUT]: 验证三平台启动等待日志、监督、本机设备 ID 大小写识别、远程状态隔离和停止通知不重启旧账号；Windows 主动安装等运行时收尾，普通退出不安装。
 * [POS]: 宿主监督与端点契约验证。远程票据被拒时检查跨 IPC 可见的错误消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test as nodeTest } from 'node:test'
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

test('remote access teardown releases power without a renderer query restarting the old account', async (t, platform) => {
  const f = fixture(t, { platform, exitOnStop: false }), active = new Set(), received = [], failures = []
  const power = new EventEmitter()
  power.isOnBatteryPower = () => false
  const electron = { ...f.electron, app: { ...f.electron.app, once() {} }, powerMonitor: power, powerSaveBlocker: {
    start: () => { active.add(0); return 0 }, stop: id => active.delete(id),
  } }
  f.capability.answer = async () => ({ phase: 'online', supported: true, device: { enabled: true } })
  // ---- 模拟设备页收到通知后，经真实 IPC 重读本机状态 ----
  f.webContents.send = channel => {
    if (channel === 'device:remote:changed') queueMicrotask(() => {
      void f.invoke('device:remote:status').then(value => received.push(value), error => failures.push(error))
    })
  }
  try {
    await f.runtime.syncRuntimeToAccount(); f.children[0].ready()
    loadModule(join(desktop, 'device-access.ts'), {
      electron, './runtime': f.runtime, './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }), './logging': { writeLog() {} },
    }, f.hostProcess).setupDeviceAccess()
    await settle()
    assert.equal(received.length, 1, 'confirmed state still reaches the renderer through IPC')
    assert.equal(active.size, platform === 'linux' ? 0 : 1)
    const stopping = f.beforeAccountUpdate(userId)
    await settle()
    assert.equal(active.size, 0, 'power is released before the old process exits')
    assert.equal(f.children[0].exitCode, null)
    f.children[0].crash(0)
    await stopping; await settle()
    assert.equal(f.children.length, 1, 'account teardown must not spawn another process')
    assert.equal(f.runtime.runtimeStatus(), 'stopped')
    assert.equal(received.length, 1, 'internal invalidation does not ask the renderer to restart the runtime')
    assert.deepEqual(failures, [])
  } finally {
    f.webContents.send = () => {}
    f.logout()
    for (const child of f.children) child.crash(0)
    await f.runtime.stopRuntime()
  }
})

test('remote access state is observed without a window and stale notifications cannot overwrite newer intent', async (t, platform) => {
  const f = fixture(t, { platform }), observed = []
  f.runtime.setDeviceRemoteChangedListener(value => observed.push(value))
  assert.deepEqual(observed, [null])
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  const enabled = { phase: 'online', device: { enabled: true } }
  f.capability.answer = async () => enabled
  f.capability.options.onDeviceRemoteChanged()
  await settle()
  assert.equal(observed.at(-1), enabled)
  assert.equal(f.capability.requests.at(-1).method, '_monkeyai/device/remote/status')

  const count = observed.length
  f.capability.answer = async () => { throw Error('temporarily unavailable') }
  f.capability.options.onDeviceRemoteChanged(); await settle()
  assert.equal(observed.length, count, 'a failed read does not invent a disabled switch')
  const pending = []
  f.capability.answer = () => new Promise(resolve => pending.push(resolve))
  f.capability.options.onDeviceRemoteChanged()
  f.capability.options.onDeviceRemoteChanged()
  const disabled = { phase: 'disabled', device: { enabled: false } }
  pending[1](disabled); await settle()
  pending[0](enabled); await settle()
  assert.equal(observed.at(-1), disabled, 'an earlier status response cannot reacquire power after disable')
})

test('remote state invalidation precedes account teardown and discards old process responses after restart', async (t, platform) => {
  const f = fixture(t, { platform }), observed = []
  f.runtime.setDeviceRemoteChangedListener(value => observed.push(value))
  await f.runtime.syncRuntimeToAccount(); f.children[0].ready()
  const pending = []
  f.capability.answer = () => new Promise(resolve => pending.push(resolve))
  f.capability.options.onDeviceRemoteChanged()
  f.switchAccount({ id: '00000000-0000-4000-8000-000000000020', user: { id: '00000000-0000-4000-8000-000000000020' }, server: { kind: 'private', url: 'https://other.invalid' } })
  assert.equal(observed.at(-1), null)
  pending[0]({ device: { enabled: true } }); await settle()
  assert.equal(observed.at(-1), null)
  f.children[1].ready()
  f.capability.options.onDeviceRemoteChanged()
  await f.runtime.stopRuntime()
  await f.runtime.syncRuntimeToAccount(); f.children[2].ready()
  pending[1]({ device: { enabled: true } }); await settle()
  assert.equal(observed.at(-1), null, 'same account and port cannot reuse the old process response')
  const enabled = { phase: 'connecting', device: { enabled: true } }
  f.capability.answer = async () => enabled
  f.capability.options.onDeviceRemoteChanged(); await settle()
  assert.equal(observed.at(-1), enabled)
  f.children[2].crash()
  assert.equal(observed.at(-1), null, 'an unexpected runtime exit releases the native power request')
})

test('native upload scope cannot survive account changes or a main-frame reload', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  const serverId = '30000000-0000-4000-8000-000000000001'
  f.capability.answer = async () => ({ supported: true, serverId, devices: [] })
  await f.runtime.runtimeDevices(f.webContents)
  const sender = { mainFrame: { url: 'app://monkeyai', processId: 1, routingId: 1 }, isDestroyed: () => false }
  f.runtime.bindRuntimeTarget(sender, { serverId, userId, machineId: '40000000-0000-4000-8000-000000000001', name: 'Win', transport: 'relay' })
  const scope = f.runtime.captureRemoteRuntime(sender)
  f.capability.answer = async () => { throw Object.assign(new Error('Invalid request'), { data: { reason: 'device_revoked' } }) }
  await assert.rejects(scope.endpoint(), { message: 'device_revoked' })
  assert.equal(scope.profile, `/profiles/${userId}`)
  assert.equal(scope.target.machineId, '40000000-0000-4000-8000-000000000001')
  assert.doesNotThrow(scope.assertCurrent)
  sender.mainFrame = { url: 'app://monkeyai', processId: 1, routingId: 1 }
  assert.throws(scope.assertCurrent, /invalid_sender/)
  const next = f.runtime.captureRemoteRuntime(sender)
  f.switchAccount({ id: '00000000-0000-4000-8000-000000000020', user: { id: '00000000-0000-4000-8000-000000000020', name: 'Other' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' })
  assert.throws(next.assertCurrent, /device_target_changed/)
  await assert.rejects(next.endpoint(), /device_target_changed/)
})

test('local host request discards a result after the account changes', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  let resolveRequest
  f.capability.answer = () => new Promise(resolve => { resolveRequest = resolve })
  const request = f.runtime.localRuntimeRequest(f.webContents, '_monkeyai/device/remote/status', {})
  const rejected = assert.rejects(request, /device_target_changed/)
  await settle()
  f.switchAccount({ id: '00000000-0000-4000-8000-000000000020', user: { id: '00000000-0000-4000-8000-000000000020', name: 'Other' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' })
  resolveRequest({ phase: 'online', supported: true })
  await rejected
})

test('a remote workbench uses controller account requests without requesting a device ticket', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  const serverId = '10000000-0000-4000-8000-000000000001'
  f.capability.answer = async () => ({ supported: true, serverId, devices: [] })
  await f.runtime.runtimeDevices(f.webContents)
  const sender = { mainFrame: { url: 'app://monkeyai', processId: 1, routingId: 1 }, isDestroyed: () => false }
  f.runtime.bindRuntimeTarget(sender, { serverId, userId, machineId: '30000000-0000-4000-8000-000000000001', transport: 'relay', name: 'Remote' })
  f.capability.requests.length = 0
  f.capability.answer = async () => ({ source: 'controller' })
  assert.deepEqual(await f.runtime.accountRuntimeRequest(sender, '_monkeyai/billing/account', {}), { source: 'controller' })
  assert.deepEqual(f.capability.requests, [{ method: '_monkeyai/billing/account', params: {} }])
  let resolveRequest
  f.capability.answer = () => new Promise(resolve => { resolveRequest = resolve })
  const pending = f.runtime.accountRuntimeRequest(sender, '_monkeyai/billing/account', {})
  const rejected = assert.rejects(pending, /device_target_changed/)
  await settle()
  f.switchAccount({ id: '00000000-0000-4000-8000-000000000020', user: { id: '00000000-0000-4000-8000-000000000020', name: 'Other' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' })
  resolveRequest({ source: 'old-account' })
  await rejected
})

// 各宿主都执行三个平台分支；纯替身场景限时，避免挂住整条 CI。
function test(name, run) {
  for (const platform of ['darwin', 'linux', 'win32']) {
    nodeTest(`${platform}: ${name}`, { timeout: 5_000 }, t => run(t, platform))
  }
}

function loadModule(path, dependencies = {}, hostProcess = process) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module, hostProcess)
  return module.exports
}

// 用替身 child_process.spawn 驱动真实的 runtime.ts：崩溃、ready 状态行、关 stdin、SIGTERM 与强杀都由测试触发。
// 运行时的本机 HTTP 面 token 由 main 生成、随 init 行经 stdin 交过去，所以测试从替身收到的 init 行里读它。
function fixture(t, { platform, machineId = '20000000-0000-4000-8000-000000000001', retained = [], scheduleDB = () => false, exitOnStop = true, runtimeBin = () => '/bin/monkeyai-runtime', writeLog = () => {}, activateBrowserRuntime = async () => undefined } = {}) {
  let account = { id: userId, user: { id: userId, name: 'User' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' }
  const children = [], handlers = new Map(), logged = [], capability = { requests: [], connects: [], answer: async () => ({}) }
  let accountChanged = () => {}
  let beforeAccountUpdate = async () => {}
  let logoutHook = async () => false
  let reloadHook = async () => false
  let legacy = null
  const dropped = []
  class Child extends EventEmitter {
    work = true
    scopes = false
    acknowledge(cmd) { this.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'desktopScope', seq: cmd.seq, work: !!cmd.token || this.work }) + '\n')) }
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    stdin = {
      lines: [], ended: false,
      write: data => {
        this.stdin.lines.push(String(data))
        const cmd = JSON.parse(data)
        if (cmd.type === 'desktopScope') {
          if (this.scopes) queueMicrotask(() => this.acknowledge(cmd))
          else this.waiting = cmd
        }
        return true
      },
      // 真实 Go runtime 收到 EOF 会退出；Windows 只走这条停止路径。
      end: () => {
        this.stdin.ended = true
        if (exitOnStop) queueMicrotask(() => this.crash(0))
      },
      on() {},
    }
    killed = []
    exitCode = null
    signalCode = null
    pid = 4000 + children.length
    kill(signal) {
      this.killed.push(signal)
      if (exitOnStop && signal !== 'SIGKILL') queueMicrotask(() => this.crash(0))
      return true
    }
    /** stdout 上的 ready 状态行；port 为 null 时不带端口 */
    ready(port = 52011, extra = {}) {
      this.scopes = !!extra.desktopScopes
      this.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'ready', version: '0.1.0', ...(port === null ? {} : { port }), ...extra }) + '\n'))
      if (this.scopes && this.waiting) this.acknowledge(this.waiting)
    }
    crash(code = 1) { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code) }
    get init() { return JSON.parse(this.stdin.lines[0]) }
  }
  // IPC 只接受主窗口主 frame：连接请求带上主窗口的 webContents
  const webContents = { mainFrame: { url: 'app://monkeyai', processId: 1, routingId: 1 }, isDestroyed: () => false, postMessage: () => {}, send: () => {} }
  const window = { isDestroyed: () => false, webContents }
  const appEvents = new Map(), quits = []
  const electron = {
    app: { getLocale: () => 'zh-CN', getSystemLocale: () => 'zh-CN', isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: (name, handler) => appEvents.set(name, handler), quit: () => quits.push(true) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
  }
  const childProcess = { spawn: (bin, args, options) => { const child = new Child(); child.bin = bin; child.args = args; child.options = options; children.push(child); return child } }
  const accounts = {
    currentAccount: () => account, loggedInAccounts: () => [...new Map([...retained, account].filter(Boolean).map(a => [a.id,a])).values()], profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key',
    legacyCredentials: () => legacy, dropLegacyCredentials: id => dropped.push(id),
    setAccountChangeListener: fn => { accountChanged = fn }, setBeforeAccountUpdate: fn => { beforeAccountUpdate = fn }, setLogoutHook: fn => { logoutHook = fn }, setReloadCredentialsHook: fn => { reloadHook = fn },
  }
  // main 的能力连接：记下 runtime 地址、它发的请求，并能替 runtime 推会话删除
  class CapabilityHost {
    constructor(options) { capability.options = options }
    connect(endpoint) { capability.endpoint = endpoint; capability.connects.push(endpoint) }
    disconnect() { capability.endpoint = null }
    refresh() {}
    request(method, params) { capability.requests.push({ method, params }); return capability.answer(method, params) }
  }
  const hostProcess = Object.create(process)
  Object.defineProperty(hostProcess, 'platform', { value: platform })
  const runtime = loadModule(join(desktop, 'runtime.ts'), { electron, './os-info': { deviceName: () => 'test-host', osName: () => ({ darwin: 'macos', win32: 'windows', linux: 'linux' })[platform], osVersion: () => '6.0.0' }, './prefs': { machineId: () => machineId, readPrefs: () => ({}) }, 'node:child_process': childProcess, 'node:fs': { existsSync: scheduleDB }, './accounts': accounts, './runtime-bin': { runtimeBin, engineBin: () => '/bin/ohmyagent' }, './runtime-env': loadModule(join(desktop, 'runtime-env.ts')), './server-addresses': { resolutionEnv: async () => ({}) }, './browser/setup': { activateBrowserRuntime, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, '@monkeyai/capability-kit': { CapabilityHost }, './logging': { runtimeOutputLogger: stream => ({ write(chunk) { logged.push([stream, String(chunk)]) }, flush() {} }), writeLog }, './device-windows': loadModule(join(desktop, 'device-windows.ts')), './device-connections': loadModule(join(desktop, 'device-connections.ts')), './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) }, hostProcess)
  t.after(() => { for (const child of children) child.crash(0) })
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  const invoke = (channel, ...args) => handlers.get(channel)({ sender: webContents, senderFrame: webContents.mainFrame }, ...args)
  const endpoint = () => invoke('runtime:endpoint')
  const beforeQuit = () => { const event = { prevented: false, preventDefault() { this.prevented = true } }; appEvents.get('before-quit')(event); return event }
  return { runtime, children, endpoint, invoke, logged, capability, quits, beforeQuit, dropped, electron, hostProcess, beforeAccountUpdate: id => beforeAccountUpdate(id), setLegacy: value => { legacy = value }, logoutHook: (...args) => logoutHook(...args), account: () => account, reloadHook: (...args) => reloadHook(...args), logout: () => { account = null }, setAccount: next => { account = next }, switchAccount: next => { account = next; accountChanged() }, webContents }
}

const otherUser = '00000000-0000-4000-8000-000000000020'
const otherAccount = { id: otherUser, user: { id: otherUser }, server: { kind: 'private', url: 'https://other.invalid' } }

test('即使两个账号都有方案，切号仍退出原进程；切回从原目录重新启动', async (t, platform) => {
  const retained = []
  const f = fixture(t,{platform,retained,scheduleDB:()=>true}), a = f.account()
  retained.push(a,otherAccount)
  await f.runtime.syncRuntimeToAccount(); const [first] = f.children; first.ready(52011,{desktopScopes:true})
  const initial = await f.endpoint()
  f.switchAccount(otherAccount); await f.runtime.syncRuntimeToAccount()
  const second = f.children[1]; second.ready(52012,{desktopScopes:true})
  assert.equal(first.exitCode,0)
  assert.equal(second.init.userId,otherUser); assert.equal((await f.endpoint()).token,second.init.token)
  f.switchAccount(a); await f.runtime.syncRuntimeToAccount()
  assert.equal(second.exitCode,0); assert.equal(f.children.length,3)
  const third = f.children[2]; assert.deepEqual(third.args,first.args); third.ready(52013)
  assert.notEqual((await f.endpoint()).token,initial.token)
  assert.equal(f.beforeQuit().prevented,true); await settle()
  assert.ok(f.children.every(child => child.exitCode === 0)); assert.deepEqual(f.quits,[true])
})

test('切号撤权无应答时，强杀超时不算退出；重试和迟到回执都不能越过权限检查', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const retained = [], f = fixture(t, { platform, retained, exitOnStop: false })
  retained.push(f.account()); await f.runtime.syncRuntimeToAccount()
  const [old] = f.children; old.ready(52011, { desktopScopes: true }); await f.endpoint()
  old.acknowledge = () => {}; f.switchAccount(otherAccount); await settle()
  const denied = assert.rejects(f.endpoint(), /runtime_not_ready/)
  assert.equal(old.stdin.ended, true)
  t.mock.timers.tick(3000); await settle(); assert.equal(old.killed.at(-1), 'SIGKILL')
  t.mock.timers.tick(3000); await denied
  old.emit('error', new Error('kill failed')); old.ready(52014, { desktopScopes: true })
  old.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'desktopScope', seq: 1, work: true }) + '\n'))
  await assert.rejects(f.endpoint(), /runtime_not_ready/); assert.equal(f.children.length, 1)
  f.switchAccount(retained[0]); await assert.rejects(f.endpoint(), /runtime_not_ready/)
  f.switchAccount(otherAccount); await assert.rejects(f.endpoint(), /runtime_not_ready/)
  old.crash(0); await settle(); assert.equal(f.children.length, 2)
  const b = f.children[1]; b.ready(52012); assert.equal((await f.endpoint()).token, b.init.token)
})

test('旧账号没报告就绪且拒绝退出时，新账号也不能启动方案', async (t, platform) => {
  t.mock.timers.enable({apis:['setTimeout','Date']})
  const f = fixture(t,{platform,exitOnStop:false,scheduleDB:()=>true})
  await f.runtime.syncRuntimeToAccount(); const [old] = f.children
  f.switchAccount(otherAccount); await settle()
  const blocked = assert.rejects(f.endpoint(), /runtime_not_ready/)
  t.mock.timers.tick(3000); await settle(); t.mock.timers.tick(3000); await blocked
  old.ready(); await assert.rejects(f.endpoint(), /runtime_not_ready/)
  assert.equal(f.children.length,1); assert.equal(f.capability.connects.length,0)
  old.crash(0); await settle(); assert.equal(f.children[1].init.userId,otherUser)
})

test('启动超期后退出客户端，迟到的退出不会重新拉起任何账号', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform, exitOnStop: false }); await f.runtime.syncRuntimeToAccount()
  t.mock.timers.tick(90_000); await settle(); f.beforeQuit()
  t.mock.timers.tick(10_000); await settle(); t.mock.timers.tick(3000); await settle()
  f.children[0].crash(0); t.mock.timers.tick(100_000); await settle(); assert.equal(f.children.length, 1)
})

test('冷启动只启动当前账号；即使其他账号仍登录且有方案也不会被唤醒', async (t, platform) => {
  t.mock.timers.enable({apis:['setTimeout','Date']})
  const f = fixture(t,{platform,retained:[otherAccount],scheduleDB:path => path.includes(otherUser)})
  await f.runtime.syncRuntimeToAccount()
  const [front] = f.children; front.ready(); assert.equal((await f.endpoint()).token,front.init.token)
  t.mock.timers.tick(120_000); await f.runtime.syncRuntimeToAccount()
  assert.deepEqual(f.children.map(c=>c.init.userId),[userId])
})

test('移除后台账号只停止其进程，旧账号退出不能向新账号发撤销请求', async (t, platform) => {
  const retained = []; const f = fixture(t,{platform,retained}); const a=f.account(); retained.push(a)
  await f.runtime.syncRuntimeToAccount();const first=f.children[0]; first.ready(52011,{desktopScopes:true})
  f.switchAccount(otherAccount);await f.runtime.syncRuntimeToAccount(); const second=f.children[1];second.ready(52012,{desktopScopes:true})
  await f.beforeAccountUpdate(a.id);assert.equal(first.stdin.ended,true)
  assert.equal(await f.logoutHook(a.id),false);assert.equal(second.stdin.ended,false)
  assert.equal(f.capability.requests.some(r=>r.method.includes('/auth/logout')),false)
})

test('A 正在退出时切到 B，撤销请求不跟随窗口', async (t, platform) => {
  const retained=[]; const f=fixture(t,{platform,retained}); retained.push(f.account())
  await f.runtime.syncRuntimeToAccount();const first=f.children[0];first.ready(52011,{desktopScopes:true})
  let release
  f.capability.answer = method => method.endsWith('/logout/prepare') ? new Promise(resolve => { release=resolve }) : Promise.resolve({})
  const revoking=f.logoutHook(userId); await settle()
  f.switchAccount(otherAccount); await f.runtime.syncRuntimeToAccount();const second=f.children[1];second.ready(52012,{desktopScopes:true})
  release({});assert.equal(await revoking,false);assert.equal(first.stdin.ended,true);assert.equal(second.stdin.ended,false)
  assert.equal(f.capability.requests.some(r=>r.method.endsWith('/auth/logout')),false)
})

test('切号时旧进程尚未就绪也会退出，迟到握手不改变新账号连接', async (t, platform) => {
  const retained=[]; const f=fixture(t,{platform,retained,scheduleDB:()=>true}); retained.push(f.account())
  await f.runtime.syncRuntimeToAccount(); const first=f.children[0]
  f.switchAccount(otherAccount); await settle(); assert.equal(f.children[1].init.userId, otherUser)
  first.ready(52011,{desktopScopes:true}); await f.runtime.syncRuntimeToAccount()
  assert.equal(first.exitCode,0);assert.equal(f.children.length,2)
  f.children[1].ready(52012); assert.equal((await f.endpoint()).token,f.children[1].init.token)
  await f.runtime.stopRuntime()
})

// 执行真实 SDK 的 quitAndInstall、安装参数与退出钩子；Electron 生命周期与进程启动使用替身。
function updaterFixture(t, f) {
  const lifecycle = new EventEmitter(), launches = []
  const { electron, hostProcess } = f
  let exited = false
  electron.autoUpdater = new EventEmitter()
  electron.Notification = { isSupported: () => false }
  electron.app.isPackaged = true
  electron.app.once = lifecycle.once.bind(lifecycle)
  electron.app.quit = () => {
    if (exited || f.beforeQuit().prevented) return
    lifecycle.emit('will-quit')
    exited = true
    lifecycle.emit('quit', {}, 0)
  }
  Object.defineProperties(hostProcess, { env: { value: {} }, resourcesPath: { value: '/test-resources' } })
  const { NsisUpdater } = require('electron-updater/out/NsisUpdater')
  const { BaseUpdater } = loadModule(require.resolve('electron-updater/out/BaseUpdater'), {
    electron, './AppUpdater': require('electron-updater/out/AppUpdater'),
  })
  const updater = new NsisUpdater(undefined, {
    version: '26.1012.3', isPackaged: true,
    quit: () => electron.app.quit(),
    onQuit: handler => lifecycle.once('quit', (_, code) => handler(code)),
  })
  updater.logger = null
  updater.quitAndInstall = BaseUpdater.prototype.quitAndInstall.bind(updater)
  const release = { version: '26.1013.1' }
  updater.checkForUpdates = async () => { updater.emit('update-available', release); return { updateInfo: release } }
  updater.downloadUpdate = async () => {
    updater.downloadedUpdateHelper = { file: '/test-cache/update.exe', downloadedFileInfo: { isAdminRightsRequired: false } }
    updater.emit('update-downloaded', release)
    updater.addQuitHandler()
    return []
  }
  updater.restoreDownloadedUpdate = async () => {}
  updater.spawnLog = async (file, args) => {
    launches.push({ file, args, runtimeExitCode: f.children[0]?.exitCode })
    return true
  }
  const host = loadModule(join(desktop, 'updater.ts'), {
    './window-visibility': loadModule(join(desktop, 'window-visibility.ts')),
    electron, 'electron-updater': { autoUpdater: updater },
    './windows-updater': { WindowsUpdater: class { constructor() { return updater } } },
    './mac-updater': {},
    'node:fs': { existsSync: file => file.endsWith('app-update.yml'), readFileSync: () => 'provider: generic\nurl: https://updates.example.test/win/x64\n' },
    './prefs': { readPrefs: () => ({}), writePrefsPatch() {} },
    './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }),
    './update-controller': loadModule(join(desktop, 'update-controller.ts')),
  }, hostProcess).setupUpdater()
  t.after(() => lifecycle.emit('will-quit'))
  return { host, launches, quit: () => electron.app.quit(), exited: () => exited }
}

test('unexpected exits back off exponentially, ready resets the schedule, and waiting connections fail fast', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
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

test('窗口没有重连请求也会重启前台账号，重复通知不多启动一次', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout','Date'] })
  const f = fixture(t,{platform})
  await f.runtime.syncRuntimeToAccount(); f.children[0].ready(); f.children[0].crash()
  t.mock.timers.tick(999); await settle(); assert.equal(f.children.length,1)
  t.mock.timers.tick(1); await settle(); assert.equal(f.children.length,2)
  assert.equal(f.children[1].init.userId,userId); f.children[1].ready(); await f.endpoint()
  t.mock.timers.tick(RESTART_COOLDOWN_MS); await settle(); assert.equal(f.children.length,2)
  await f.runtime.stopRuntime()
})

test('A 的连接正在等待重试时，切到 B 无需等 A 的一秒倒计时', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const retained = [], f = fixture(t, { platform, retained, scheduleDB: path => path.includes(userId) })
  retained.push(f.account())
  await f.runtime.syncRuntimeToAccount(); f.children[0].ready(); f.children[0].crash()
  const waiting = assert.rejects(f.endpoint(), /device_target_changed|no_active_account/)
  await settle(); f.switchAccount(otherAccount); await settle()
  const b = f.children[1]; assert.equal(b.init.userId, otherUser); b.ready()
  await waiting
  t.mock.timers.tick(1000); await settle(); assert.equal(f.children.length,2)
  await f.runtime.stopRuntime()
})

test('A 连续启动失败不阻塞 B，切走后不再自动重启 A', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout','Date'] })
  const retained = [], f=fixture(t,{platform,retained,scheduleDB:path=>path.includes(userId)})
  retained.push(f.account()); await f.runtime.syncRuntimeToAccount()
  for (let n=0;n<RESTART_FAILURE_LIMIT;n++) {
    f.children[n].crash()
    if(n+1<RESTART_FAILURE_LIMIT){t.mock.timers.tick(1000*2**n);await settle()}
  }
  assert.equal(f.runtime.runtimeFailed(),true)
  f.switchAccount(otherAccount);await settle();const b=f.children.at(-1)
  assert.equal(b.init.userId,otherUser);assert.equal(f.runtime.runtimeFailed(),false);b.ready()
  t.mock.timers.tick(RESTART_COOLDOWN_MS-1);await settle();assert.equal(f.children.at(-1),b)
  t.mock.timers.tick(1);await settle();assert.equal(f.children.at(-1),b);assert.equal(b.stdin.ended,false)
  await f.runtime.stopRuntime()
})

test('five consecutive failures trip the circuit: connections fail with runtime_failed until the cooldown ends', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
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
  assert.deepEqual(await pending, { httpBase: 'http://127.0.0.1:52011', token: f.children.at(-1).init.token })
})

test('a runtime that ignores the stop request is killed after the grace period, and stop resolves even without an exit event', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, { platform, exitOnStop: false })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  f.logout()
  const stopping = f.runtime.syncRuntimeToAccount()
  await settle()
  // 先关 stdin（运行时视同宿主离开）并发 SIGTERM，不强杀
  assert.equal(f.children[0].stdin.ended, true)
  assert.deepEqual(f.children[0].killed, platform === 'win32' ? [] : ['SIGTERM'])
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  t.mock.timers.tick(9_999)
  await settle()
  assert.equal(f.children[0].killed.includes('SIGKILL'), false, 'the grace period is honoured')
  t.mock.timers.tick(1)
  await settle()
  assert.equal(f.children[0].killed.at(-1), 'SIGKILL')
  let resolved = false
  void stopping.then(() => { resolved = true })
  await settle()
  assert.equal(resolved, false, 'after the kill we still wait for exit')
  t.mock.timers.tick(3_000)
  await stopping
  assert.equal(f.children.length, 1, 'nothing new starts while the old process is being stopped')
})

test('a planned stop while a connection waits for ready rejects that connection instead of leaking it', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  const waiting = assert.rejects(f.endpoint(), error => error.message === 'runtime_stopped')
  await settle()
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  await waiting
  assert.equal(f.children[0].stdin.ended, true)
  assert.equal(f.children[0].exitCode, 0)
  assert.deepEqual(f.children[0].killed, platform === 'win32' ? [] : ['SIGTERM'])
})

test('the runtime is launched as `monkeyai-runtime serve` with the init line on stdin: profile, engine, data key, token and page origin', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  const child = f.children[0]
  assert.equal(child.bin, '/bin/monkeyai-runtime')
  assert.deepEqual(child.args, ['serve', '--profile-dir', `/profiles/${userId}`, '--engine-bin', '/bin/ohmyagent'])
  assert.deepEqual(child.options.stdio, ['pipe', 'pipe', 'pipe'])
  const init = child.init
  assert.equal(init.type, 'init')
  assert.equal(init.serverUrl, 'https://server.invalid')
  assert.equal(init.userId, userId)
  assert.equal(init.dataKey, 'synthetic-key', 'the data key travels on stdin, never in the environment or arguments')
  assert.equal(init.webOrigin, 'app://monkeyai', 'the runtime learns which page origin to admit')
  assert.match(init.token, /^[A-Za-z0-9_-]{43}$/, 'the local connection token is generated here')
  assert.equal(init.platform, 'desktop')
  assert.equal(init.clientVersion, 'dev')
  assert.equal(init.machineId, '20000000-0000-4000-8000-000000000001')
  assert.equal(init.device.platform, { darwin: 'macos', win32: 'windows', linux: 'linux' }[platform])
  assert.equal(init.device.locale, 'zh-CN')
  assert.equal('credentials' in init, false, 'tokens are the runtime\'s own business now')
  assert.equal(child.options.env, undefined, 'no custom environment: the data key must not leak into child processes')
  assert.equal(child.stdin.lines.length, 1)
})

test('前台启动超过 90 秒后自动恢复，迟到的就绪消息不能重新绑定窗口', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount(); const [old] = f.children
  t.mock.timers.tick(89_999); assert.equal(old.stdin.ended, false)
  t.mock.timers.tick(1); old.ready(); await settle()
  assert.equal(old.stdin.ended, true); assert.equal(f.capability.connects.length, 0)
  t.mock.timers.tick(1_000); await settle(); assert.equal(f.children.length, 2)
  f.children[1].ready(); assert.equal((await f.endpoint()).token, f.children[1].init.token)
  await f.runtime.stopRuntime(); t.mock.timers.tick(100_000); await settle()
  assert.equal(f.children.length, 2)
})

test('桌面独立记录一次仍在等待 ready 的 PID 和 stderr 静默时长', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const logs = []
  const f = fixture(t, { platform, writeLog: (...args) => logs.push(args) })
  await f.runtime.syncRuntimeToAccount()
  const [child] = f.children
  t.mock.timers.tick(1000)
  child.stderr.emit('data', Buffer.from('private fixture data'))
  t.mock.timers.tick(19_000)
  t.mock.timers.tick(69_999); child.ready()
  t.mock.timers.tick(90_000)
  assert.deepEqual(logs.filter(([level]) => level === 'warn'), [
    ['warn', 'main', 'runtime waiting for ready pid=4000 elapsed_ms=20000 stderr_idle_ms=19000'],
  ])
  assert.equal(child.stdin.ended, false)
})

test('the page gets the HTTP surface of the ready runtime only, never a stale or malformed one', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  const waiting = f.endpoint()
  await settle()
  f.children[0].ready(52011)
  const endpoint = { httpBase: 'http://127.0.0.1:52011', token: f.children[0].init.token }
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
  f.children[0].ready(52012)
  f.children[1].ready(52013)
  assert.deepEqual(await replaced, { httpBase: 'http://127.0.0.1:52013', token: f.children[1].init.token })
  assert.notEqual(f.children[1].init.token, f.children[0].init.token, 'every launch gets a fresh token')
  f.logout()
  await f.runtime.syncRuntimeToAccount()
  await assert.rejects(f.endpoint(), error => error.message === 'no_active_account')
})

test('a runtime that reports no usable port is killed and treated as a crash', async (t, platform) => {
  t.mock.method(console, 'error', () => {})
  for (const port of [null, 0, 65536, 52011.5, '52011']) {
    const f = fixture(t, { platform })
    await f.runtime.syncRuntimeToAccount()
    const pending = f.endpoint()
    await settle()
    f.children[0].ready(port)
    assert.deepEqual(f.children[0].killed, ['SIGKILL'], JSON.stringify(port))
    assert.notEqual(f.runtime.runtimeStatus(), 'ready')
    f.children[0].crash(null)
    await assert.rejects(pending, error => error.message === 'runtime_exited')
    assert.deepEqual(f.capability.connects, [], 'main never connects to it')
  }
})

test('stdout lines that are not status lines go to the log, split on newlines across chunks, and the token never appears there', async (t, platform) => {
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  const child = f.children[0]
  child.stdout.emit('data', Buffer.from('plain output\n{"event":"other"}\npartial'))
  child.stdout.emit('data', Buffer.from(' line\n'))
  child.ready()
  assert.deepEqual(f.logged, [['stdout', 'plain output\n'], ['stdout', '{"event":"other"}\n'], ['stdout', 'partial line\n']])
  assert.equal(f.runtime.runtimeStatus(), 'ready')
  assert.equal(JSON.stringify(f.logged).includes(child.init.token), false)
})

test('a runtime that cannot be spawned counts as an exit, and a missing binary is reported to the page', async (t, platform) => {
  t.mock.method(console, 'error', () => {})
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  const pending = f.endpoint()
  await settle()
  f.children[0].pid = undefined // spawn 失败的 ChildProcess 没有操作系统 PID
  f.children[0].emit('error', new Error('spawn ENOENT'))
  await assert.rejects(pending, error => error.message === 'runtime_exited')
  assert.equal(f.runtime.runtimeStatus(), 'exited')
  const missing = fixture(t, { platform, runtimeBin: () => { throw new Error('runtime binary is missing: /bin/monkeyai-runtime (run pnpm runtime:go)') } })
  await assert.rejects(missing.endpoint(), /runtime binary is missing/)
  assert.equal(missing.children.length, 0)
})

test('logout asks the ready runtime to revoke its credentials over ACP, stops one that is not ready, and never hangs on it', async (t, platform) => {
  const f = fixture(t, { platform })
  assert.equal(await f.logoutHook(), false, 'no runtime, nothing to ask')
  assert.deepEqual(f.capability.requests, [])
  await f.runtime.syncRuntimeToAccount()
  // 还在启动：停掉它，让 main 自己撤销；它起来后不能再把凭据写回去
  assert.equal(await f.logoutHook(), false)
  assert.equal(f.children[0].stdin.ended, true)
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  await f.runtime.syncRuntimeToAccount()
  f.children[1].ready()
  assert.equal(await f.logoutHook(), true)
  assert.deepEqual(f.capability.requests, [{ method: '_monkeyai/auth/logout/prepare', params: {} }, { method: '_monkeyai/auth/logout', params: {} }])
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

test('a re-login at the same address makes the ready runtime of that account re-read its credentials file without a restart', async (t, platform) => {
  const f = fixture(t, { platform })
  const server = 'https://server.invalid'
  assert.equal(await f.reloadHook(userId, server), false, 'no runtime yet')
  await f.runtime.syncRuntimeToAccount()
  // 还在启动：它读到的可能是登录前的旧文件，就绪后补一次重读
  assert.equal(await f.reloadHook(userId, server), true, 'queued until ready')
  assert.deepEqual(f.capability.requests, [])
  f.children[0].ready()
  await settle()
  assert.deepEqual(f.capability.requests, [{ method: '_monkeyai/auth/credentials', params: { server } }], 'the queued reload is sent once the runtime is ready')
  assert.equal(await f.reloadHook(userId, server), true)
  assert.equal(f.capability.requests.length, 2)
  assert.equal(await f.reloadHook('someone-else', server), false, 'another account cannot use this runtime')
  assert.equal(await f.reloadHook(userId, 'https://elsewhere.invalid'), false, 'a runtime bound to another address is restarted by the account change instead')
  t.mock.method(console, 'warn', () => {})
  f.capability.answer = async () => { throw new Error('credentials_unavailable') }
  assert.equal(await f.reloadHook(userId, server), false)
  assert.equal(f.children.length, 1, 'no restart happened here')
  // 运行时不应答也不能把登录卡住
  t.mock.timers.enable({ apis: ['setTimeout'] })
  f.capability.answer = () => new Promise(() => {})
  const stuck = f.reloadHook(userId, server)
  await settle()
  t.mock.timers.tick(15_000)
  assert.equal(await stuck, false)
})

test('logout during a restart backoff cancels the pending restart instead of spawning a runtime for the account being signed out', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].crash()
  const restarting = f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.children.length, 1, 'waiting for the backoff')
  assert.equal(await f.logoutHook(), false)
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  t.mock.timers.tick(30_000)
  await restarting
  await settle()
  assert.equal(f.children.length, 1, 'the backed-off restart was cancelled')
})

test('a start that fails before spawning leaves the supervisor stopped', async (t, platform) => {
  t.mock.method(console, 'error', () => {})
  const f = fixture(t, { platform, runtimeBin: () => { throw new Error('runtime binary is missing') } })
  await assert.rejects(f.runtime.syncRuntimeToAccount(), /runtime binary is missing/)
  assert.equal(f.runtime.runtimeStatus(), 'stopped')
  assert.equal(f.children.length, 0)
})

test('quitting waits for the runtime to exit before letting the app go', async (t, platform) => {
  const f = fixture(t, { platform, exitOnStop: false })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  const first = f.beforeQuit()
  assert.equal(first.prevented, true, 'the first quit is held back while the runtime stops')
  assert.equal(f.children[0].stdin.ended, true)
  assert.equal(f.beforeQuit().prevented, true, '重复退出不能跳过正在进行的收尾')
  await f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.children.length, 1, '退出期间的连接请求不能重新启动 runtime')
  assert.deepEqual(f.quits, [])
  f.children[0].crash(0)
  await settle()
  assert.deepEqual(f.quits, [true], 'the app is asked to quit again once the runtime is gone')
  const second = f.beforeQuit()
  assert.equal(second.prevented, false, 'the second quit goes through')
  // 没有运行时在跑时直接放行
  const idle = fixture(t, { platform })
  assert.equal(idle.beforeQuit().prevented, false)
})

test('quitting waits for a stop already started by an account transition', async (t, platform) => {
  const f = fixture(t, { platform, exitOnStop: false })
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  f.logout()
  const transition = f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.children[0].stdin.ended, true)
  assert.equal(f.beforeQuit().prevented, true)
  assert.deepEqual(f.quits, [])
  f.children[0].crash(0)
  await transition
  await settle()
  assert.deepEqual(f.quits, [true])
})

test('quitting prevents a pending startup from spawning after browser activation completes', async (t, platform) => {
  let activate
  const ready = new Promise(resolve => { activate = resolve })
  const f = fixture(t, { platform, activateBrowserRuntime: () => ready })
  const starting = f.runtime.syncRuntimeToAccount()
  await settle()
  assert.equal(f.runtime.runtimeStatus(), 'starting')
  assert.equal(f.beforeQuit().prevented, false)
  activate()
  await starting
  await f.runtime.syncRuntimeToAccount()
  assert.equal(f.children.length, 0)
})

for (const explicit of [true, false]) {
  nodeTest(`Windows ${explicit ? 'restart update waits for runtime cleanup' : 'normal quit never launches NSIS'}`, { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const f = fixture(t, { platform: 'win32', exitOnStop: false })
    await f.runtime.syncRuntimeToAccount()
    f.children[0].ready()
    const update = updaterFixture(t, f)
    await settle()
    update.host.download()
    await settle()
    assert.equal(update.host.getStatus().state, 'downloaded')
    if (explicit) { update.host.install(); update.host.install() }
    else update.quit()
    await settle()
    assert.equal(f.children[0].stdin.ended, true)
    update.quit()
    await f.runtime.syncRuntimeToAccount()
    t.mock.timers.tick(5_000)
    await settle()
    assert.equal(update.exited(), false)
    assert.deepEqual(update.launches, [], 'runtime 仍在收尾，NSIS 不能提前启动或触发自动安装')
    assert.equal(f.children.length, 1)
    f.children[0].crash(0)
    await settle()
    assert.equal(update.exited(), true)
    assert.deepEqual(update.launches, explicit ? [{
      file: '/test-cache/update.exe',
      args: ['--updated', '/S', '--force-run'],
      runtimeExitCode: 0,
    }] : [], '显式更新只安装一次并重新打开；普通退出不安装')
  })
}

test('sessions deleted in the runtime are reported with the account they belong to', async (t, platform) => {
  const f = fixture(t, { platform })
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

test('credentials the old main kept in auth.json go over in the init line and are dropped only once the runtime confirms it saved them', async (t, platform) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t, { platform })
  const legacy = { tokens: { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: '2030-01-01T00:00:00.000Z' }, gatewayKey: { id: 'key-1', api_key: 'old-gateway' } }
  f.setLegacy(legacy)
  await f.runtime.syncRuntimeToAccount()
  assert.deepEqual(f.children[0].init.credentials, { server: 'https://server.invalid', ...legacy })
  assert.deepEqual(f.dropped, [], 'not dropped before the runtime took them over')
  // 没就绪就崩了：下次拉起再交一遍
  f.children[0].crash()
  const second = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1000)
  await second
  assert.deepEqual(f.children[1].init.credentials, { server: 'https://server.invalid', ...legacy })
  assert.deepEqual(f.dropped, [])
  // 就绪了但没写进凭据文件：旧副本留着，下次拉起再交
  f.children[1].ready(52011, { credentials: 'unsaved' })
  assert.deepEqual(f.dropped, [], 'credentials the runtime could not save are kept')
  f.children[1].crash()
  const retry = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1000)
  await retry
  assert.deepEqual(f.children[2].init.credentials, { server: 'https://server.invalid', ...legacy })
  f.children[2].ready(52011, { credentials: 'saved' })
  assert.deepEqual(f.dropped, [userId], 'only a confirmed save lets the old copy go')
  // 之后的拉起不再交接；旧凭据只走 stdin，不进日志
  f.setLegacy(null)
  f.children[2].crash()
  const third = f.runtime.syncRuntimeToAccount()
  await settle()
  t.mock.timers.tick(1000)
  await third
  assert.equal('credentials' in f.children[3].init, false)
  assert.equal(JSON.stringify(f.logged).includes('old-access'), false)
})


test('a pending endpoint request cannot receive the account selected after the request began', async (t, platform) => {
  const f = fixture(t, { platform })
  const pending = assert.rejects(f.endpoint(), /device_target_changed/)
  const other = '00000000-0000-4000-8000-000000000020'
  f.switchAccount({ id: other, user: { id: other, name: 'Other' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' })
  await settle()
  f.children.at(-1).ready(52022)
  await pending
  const endpoint = await f.endpoint()
  assert.equal(endpoint.token, f.children.at(-1).init.token)
  assert.equal(f.children.at(-1).init.userId, other)
})

test('switching away and back still invalidates a pending endpoint request', async (t, platform) => {
  const f = fixture(t, { platform })
  const pending = assert.rejects(f.endpoint(), /device_target_changed/)
  f.switchAccount(null)
  f.switchAccount({ id: userId, user: { id: userId, name: 'User' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' })
  await settle()
  f.children.at(-1).ready()
  await pending
  assert.equal((await f.endpoint()).token, f.children.at(-1).init.token)
})

test('a reloaded main frame cannot receive a previous frame endpoint response', async (t, platform) => {
  const f = fixture(t, { platform })
  const pending = assert.rejects(f.endpoint(), /invalid_sender/)
  await settle()
  f.webContents.mainFrame = { url: 'app://monkeyai', processId: 1, routingId: 1 }
  f.children.at(-1).ready()
  await pending
  assert.equal((await f.endpoint()).token, f.children.at(-1).init.token)
})

test('Electron 22 frame supports endpoint, device directory and remote-access status', async (t, platform) => {
  const machineId = 'ABCDEF01-0000-4000-8000-000000000001'
  const f = fixture(t, { platform, machineId })
  assert.equal(f.webContents.mainFrame.isDestroyed, undefined)
  await f.runtime.syncRuntimeToAccount()
  f.children[0].ready()
  assert.equal((await f.endpoint()).token, f.children[0].init.token)
  f.capability.answer = async () => ({ supported: true, serverId: '10000000-0000-4000-8000-000000000001', devices: [
    { target: { machineId: machineId.toLowerCase(), transport: 'relay' } },
    { target: { machineId: 'abcdef02-0000-4000-8000-000000000001', transport: 'relay' } },
  ] })
  const directory = await f.runtime.runtimeDevices(f.webContents)
  assert.equal(directory.supported, true)
  assert.deepEqual(directory.devices.map(row => row.target.transport), ['local', 'relay'])
  f.capability.answer = async () => ({ enabled: false, state: 'disabled' })
  assert.deepEqual(await f.runtime.localRuntimeRequest(f.webContents, '_monkeyai/device/remote/status', {}), { enabled: false, state: 'disabled' })
})

test('a disposed Electron 22 frame cannot receive endpoint or account results', async (t, platform) => {
  const f = fixture(t, { platform })
  const endpoint = assert.rejects(f.endpoint(), /invalid_sender/)
  await settle()
  Object.defineProperty(f.webContents.mainFrame, 'url', { configurable: true, get() { throw new Error('frame disposed') } })
  f.children[0].ready()
  await endpoint
  await assert.rejects(f.runtime.accountRuntimeRequest(f.webContents, '_monkeyai/billing/account', {}), /invalid_sender/)
  f.webContents.mainFrame = { url: 'app://monkeyai', processId: 1, routingId: 1 }
  assert.equal((await f.endpoint()).token, f.children[0].init.token)
})
