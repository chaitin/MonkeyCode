/**
 * [INPUT]: 依赖账号索引、主进程监督器与宿主替身。
 * [OUTPUT]: 验证绝对目录打开与文件拒绝、账号切换、凭据生命周期、登录链接交付耗时与主 frame 隔离、浏览器唤起日志脱敏与失败回退、登录失败文案及迁移后的密钥确认。
 * [POS]: 桌面账号边界测试。用隔离目录核对退出、默认移除与删除本机数据后重登的设备 ID，并核对其他账号与外部项目。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { CodedError, ErrorCode } from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const otherId = '00000000-0000-4000-8000-000000000020'
const oldServer = { kind: 'private', url: 'https://old.invalid' }
const newServer = { kind: 'private', url: 'https://new.invalid' }

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

const legacyMachineId = '20000000-0000-4000-8000-000000000001'
const bridge = loadModule(bridgePath, {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

// 登录与退出登录由运行时的子命令完成（runtime-cli.ts）：这里用替身记下 main 交给它的目录、密钥与地址，并像真的那样写、删凭据文件
function fixture(t, { desktopReturn = undefined, browserFailure = false, protocolHandler = () => 'Microsoft Edge', beforeAuthorize } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-accounts-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const handlers = new Map()
  let storageAvailable = true
  let locale = 'zh-CN'
  // IPC 只接受主窗口主 frame；测试里的 handler 调用统一注入这个可信事件
  const authorizations = []
  const webContents = { mainFrame: { processId: 1, routingId: 2, url: 'monkeyai://app/login' }, isDestroyed: () => false, postMessage: () => {}, send: (channel, value) => { authorizations.push({ channel, ...value }) } }
  const focusCalls = [], desktopReturns = []
  const window = { webContents, isMinimized: () => false, show() { focusCalls.push('show') }, focus() { focusCalls.push('focus') } }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const opened = []
  const brandingRequests = []
  const electron = {
    app: { getPath: () => dir, on: () => {}, getLocale: () => 'en-US', focus: () => {}, getApplicationNameForProtocol: protocolHandler },
    ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args.slice(1))) },
    BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null), getAllWindows: () => [window] },
    shell: { openPath: async path => { opened.push(path); return '' }, openExternal: url => {
      opened.push(url)
      if (!browserFailure) return Promise.resolve()
      const error = Object.assign(new Error(`Access denied (code=5) for '${url}'\nstate="fixture"`), { code: 'EACCES' })
      if (browserFailure === 'sync') throw error
      return Promise.reject(error)
    } },
    net: { fetch: async (url, init) => { brandingRequests.push({ url, init }); return Response.json({ product_name: '百智办公', workspace_name: '长亭科技' }) } },
    safeStorage: { isEncryptionAvailable: () => storageAvailable, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString('utf8') },
  }
  const ipc = loadModule(join(desktop, 'ipc.ts'), { electron })
  const credentials = loadModule(join(desktop, 'credentials.ts'), { electron, './secure-storage-backend': loadModule(join(desktop, 'secure-storage-backend.ts')) })
  let user = { id: userId, name: 'User' }
  let loginFailure = null
  const logins = [], logouts = []
  class LoginError extends Error { constructor(reason) { super(reason); this.name = 'LoginError'; this.reason = reason } }
  const cli = {
    LoginError,
    runLogin: async ({ server, lang, signal, authorize, target, desktopReturn }) => {
      desktopReturns.push(desktopReturn)
      if (loginFailure) throw loginFailure
      await beforeAuthorize?.({ server, signal })
      authorize(server + '/oauth/authorize?state=fixture')
      const chosen = await target(user)
      if (signal.aborted) throw new CodedError(ErrorCode.loginCancelled)
      writeFileSync(join(chosen.profileDir, 'credentials.enc.json'), JSON.stringify({ fixture: true, server }))
      logins.push({ server, lang, ...chosen })
      return user
    },
    runLogout: async (profileDir, dataKey, server) => { logouts.push({ profileDir, dataKey, server }); rmSync(join(profileDir, 'credentials.enc.json'), { force: true }) },
  }
  const accounts = loadModule(join(desktop, 'accounts.ts'), { './server-certificates': { fetchWithServerCertificate: (input, init, serverUrl) => { assert.equal(new URL(input).origin, new URL(serverUrl).origin); return modernPlatformFixture(electron).desktopPlatform().fetch(input, init) } }, electron, '@monkeyai/host-bridge': bridge, './credentials': credentials, './ipc': ipc, './runtime-cli': cli, './app-links': { desktopReturnURL: () => desktopReturn }, './prefs': { machineId: () => legacyMachineId, readPrefs: () => ({ locale }) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  accounts.setupAccounts()
  const authPath = id => join(dir, 'profiles', id, 'auth.json')
  const readAuth = id => JSON.parse(readFileSync(authPath(id), 'utf8'))
  const readIndex = () => JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))
  // runtime 保管的凭据文件；main 只在退出登录、移除账号时兜底删它
  const runtimeCredentials = id => join(dir, 'profiles', id, 'credentials.enc.json')
  const seed = (id, server = oldServer, extra = {}) => {
    const account = { id, server, user: { id: userId, name: 'Old name' }, lastUsedAt: '2026-01-01T00:00:00Z' }
    mkdirSync(join(dir, 'profiles', id), { recursive: true })
    writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ accounts: [account], currentId: id, lastServer: server }))
    writeFileSync(authPath(id), JSON.stringify({ loggedIn: true, server, user: account.user, dataKey: credentials.sealString('data-key'), ...extra }))
    writeFileSync(runtimeCredentials(id), '{"version":1}')
    // 账号状态常驻内存，绕过模块直接写盘后要显式重载
    accounts.reloadAccounts()
  }
  return { dir, accounts, handlers, credentials, ipc, event, seed, readAuth, readIndex, logins, logouts, opened, authorizations, brandingRequests, runtimeCredentials, focusCalls, desktopReturns, login: (server, requestId) => handlers.get('auth:login')({}, server, requestId), setUser: value => { user = value }, setLoginFailure: value => { loginFailure = value }, setStorageAvailable: value => { storageAvailable = value }, setLocale: value => { locale = value } }
}

test('浏览器打开失败仍向发起页面交付可复制的本次授权链接，重新登录沿用相同通道', async t => {
  const logs = []
  t.mock.method(console, 'info', line => { logs.push(line) })
  t.mock.method(console, 'warn', line => { logs.push(line) })
  for (const browserFailure of [true, 'sync']) {
    const f = fixture(t, { browserFailure })
    assert.equal((await f.login(oldServer, 'new-login')).loggedIn, true)
    f.seed(userId, oldServer, { loggedIn: false })
    assert.equal((await f.handlers.get('accounts:switch')({}, userId, 'relogin')).loggedIn, true)
    assert.deepEqual(f.authorizations, ['new-login', 'relogin'].map(requestId => ({ channel: 'auth:authorize', requestId, url: oldServer.url + '/oauth/authorize?state=fixture' })))
    assert.equal(JSON.stringify(f.readIndex()).includes('state=fixture'), false, '临时链接不写入账号索引')
    assert.equal(JSON.stringify(f.readAuth(userId)).includes('state=fixture'), false, '临时链接不写入账号文件')
    for (const attempt of [1, 2]) {
      assert.match(logs.shift(), /^\[auth\] authorize delivered elapsed_ms=\d+$/)
      assert.equal(logs.shift(), `[auth] browser open requested attempt=${attempt} protocol=https: handler="Microsoft Edge"`)
      const reason = JSON.stringify(`Access denied (code=5) for '[URL]'\nstate="[redacted]"`)
      assert.equal(logs.shift(), `[auth] cannot open the browser: attempt=${attempt} code=EACCES reason=${reason}`)
    }
    assert.deepEqual(logs, [])
  }
})

test('查询默认应用失败或未登记时仍可唤起，系统接受请求后记录结果', async t => {
  const logs = []
  t.mock.method(console, 'info', line => { logs.push(line) })
  for (const handler of ['none', 'unknown']) {
    const lookups = []
    const f = fixture(t, { protocolHandler(url) {
      lookups.push(url)
      if (handler === 'unknown') throw new Error('lookup failed')
      return ''
    } })
    const server = { kind: 'private', url: 'http://localhost' }
    await f.login(server)
    assert.deepEqual(lookups, [server.url])
    assert.deepEqual(f.opened, [server.url + '/oauth/authorize?state=fixture'])
    assert.deepEqual(logs.splice(0), [
      `[auth] browser open requested attempt=1 protocol=http: handler="${handler}"`,
      '[auth] browser open accepted attempt=1',
    ])
  }
})

test('自动化登录只交付链接，日志说明跳过系统唤起的原因', async t => {
  const previous = process.env.MONKEYAI_OAUTH_NO_BROWSER
  t.after(() => {
    if (previous === undefined) delete process.env.MONKEYAI_OAUTH_NO_BROWSER
    else process.env.MONKEYAI_OAUTH_NO_BROWSER = previous
  })
  process.env.MONKEYAI_OAUTH_NO_BROWSER = '1'
  const info = t.mock.method(console, 'info', () => {})
  const debug = t.mock.method(console, 'log', () => {})
  const f = fixture(t)
  await f.login(oldServer, 'manual')
  assert.deepEqual(f.opened, [])
  const messages = info.mock.calls.map(call => call.arguments[0])
  assert.match(messages.shift(), /^\[auth\] authorize delivered elapsed_ms=\d+$/)
  assert.deepEqual(messages, ['[auth] browser open skipped attempt=1 reason=MONKEYAI_OAUTH_NO_BROWSER'])
  assert.deepEqual(debug.mock.calls.map(call => call.arguments), [[`[auth] authorize url: ${f.authorizations[0].url}`]])
})

test('取消或主 frame 导航后的授权链接不再发送', async t => {
  for (const phase of ['cancel', 'navigate']) {
    let release
    const paused = new Promise(resolve => { release = resolve })
    const f = fixture(t, { beforeAuthorize: () => paused })
    const pending = f.login(oldServer, phase)
    await new Promise(resolve => setImmediate(resolve))
    if (phase === 'cancel') await f.handlers.get('auth:cancelLogin')({})
    else f.event.sender.mainFrame = { ...f.event.sender.mainFrame, routingId: 3 }
    release()
    if (phase === 'cancel') await assert.rejects(pending, /login_cancelled/)
    else await pending
    assert.deepEqual(f.authorizations, [])
    if (phase === 'cancel') assert.deepEqual(f.opened, [])
  }
})

test('旧登录的迟到取消不能中止已经开始的新登录', async t => {
  const waiting = []
  const f = fixture(t, { beforeAuthorize: ({ signal }) => new Promise((resolve, reject) => {
    waiting.push(resolve)
    signal.addEventListener('abort', () => reject(new CodedError(ErrorCode.loginCancelled)), { once: true })
  }) })
  const first = assert.rejects(f.login(oldServer, 'first'), /login_cancelled/)
  await new Promise(resolve => setImmediate(resolve))
  const second = f.login(newServer, 'second').then(value => ({ value }), error => ({ error }))
  await first
  await new Promise(resolve => setImmediate(resolve))
  await f.handlers.get('auth:cancelLogin')({}, 'first')
  waiting[1]()
  const outcome = await second
  assert.equal(outcome.error, undefined, '旧请求的清理不能取消新请求')
  assert.equal(outcome.value.loggedIn, true)
})

test('preload 在提交前订阅授权链接，按请求隔离并在成功或失败后退订', async () => {
  const ipcRenderer = new EventEmitter()
  const requests = []
  ipcRenderer.invoke = (channel, value, requestId) => new Promise((resolve, reject) => {
    requests.push({ channel, value, requestId, resolve, reject })
    ipcRenderer.emit('auth:authorize', {}, { requestId, url: 'https://server.invalid/oauth/authorize?state=' + requestId })
  })
  let host
  loadModule(fileURLToPath(new URL('../src/preload/bridge.ts', import.meta.url)), {
    electron: { ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { host = value } } },
  }).exposeHostApi(() => '')
  const firstLinks = [], secondLinks = []
  const first = host.login(oldServer, { requestId: 'first', onAuthorize: url => firstLinks.push(url) })
  const second = host.switchAccount(userId, { requestId: 'second', onAuthorize: url => secondLinks.push(url) })
  assert.equal(firstLinks.length, 1)
  assert.equal(secondLinks.length, 1)
  assert.notEqual(requests[0].requestId, requests[1].requestId)
  assert.equal(ipcRenderer.listenerCount('auth:authorize'), 2)
  requests[0].resolve({ loggedIn: true })
  await first
  ipcRenderer.emit('auth:authorize', {}, { requestId: requests[0].requestId, url: 'stale' })
  assert.equal(firstLinks.length, 1)
  assert.equal(secondLinks.length, 1)
  const rejected = assert.rejects(second, /login_timeout/)
  requests[1].reject(new Error('login_timeout'))
  await rejected
  assert.equal(ipcRenderer.listenerCount('auth:authorize'), 0)
  assert.deepEqual(requests.map(({ channel, value }) => ({ channel, value })), [{ channel: 'auth:login', value: oldServer }, { channel: 'accounts:switch', value: userId }])
  const cancel = host.cancelLogin('second')
  assert.equal(requests[2].channel, 'auth:cancelLogin')
  assert.equal(requests[2].value, 'second')
  requests[2].resolve()
  await cancel
})

test('按请求取消同时覆盖排队与等待授权，导航后的页面不能取消旧 frame 的登录', async t => {
  for (const phase of ['queued', 'waiting', 'navigated']) {
    let release
    const f = fixture(t, { beforeAuthorize: ({ signal }) => new Promise((resolve, reject) => {
      release = resolve
      signal.addEventListener('abort', () => reject(new CodedError(ErrorCode.loginCancelled)), { once: true })
    }) })
    const pending = f.login(oldServer, phase).then(value => ({ value }), error => ({ error }))
    if (phase !== 'queued') await new Promise(resolve => setImmediate(resolve))
    if (phase === 'navigated') {
      f.event.sender.mainFrame = { ...f.event.sender.mainFrame, routingId: 3 }
      f.event.senderFrame = f.event.sender.mainFrame
    }
    await f.handlers.get('auth:cancelLogin')({}, phase)
    release?.()
    const outcome = await pending
    if (phase === 'navigated') assert.equal(outcome.value.loggedIn, true)
    else assert.equal(outcome.error.message, 'login_cancelled')
    assert.deepEqual(f.authorizations, [])
  }
})

test('系统链接可用时由浏览器提示用户打开应用，缺失时恢复原有窗口唤起', async t => {
  for (const desktopReturn of ['monkeyai://open', 'monkeyai-dev://open', undefined]) {
    const f = fixture(t, { desktopReturn })
    const status = await f.login(oldServer)
    assert.equal(status.loggedIn, true, '是否返回应用不影响登录完成')
    assert.deepEqual(f.desktopReturns, [desktopReturn])
    assert.deepEqual(f.focusCalls, desktopReturn ? [] : ['show', 'focus'])
  }
})

test('品牌 IPC 登录前可用，不创建账号或读取凭据，非法服务器被拒绝', async t => {
  const f = fixture(t)
  const read = server => f.handlers.get('auth:branding')({}, server)
  assert.deepEqual(await read(oldServer), { productName: '百智办公', workspaceName: '长亭科技' })
  assert.equal(f.brandingRequests[0].url, 'https://old.invalid/api/auth/v1/branding')
  assert.equal(f.brandingRequests[0].init.credentials, 'omit')
  assert.equal(f.accounts.currentAccount(), null)
  assert.equal(existsSync(join(f.dir, 'profiles')), false)
  assert.deepEqual(f.logins, [])
  assert.throws(() => read({ kind: 'private', url: 'file:///tmp' }), /invalid_server/)
  await assert.rejects(read({ kind: 'private', url: 'https://user:secret@old.invalid' }), /invalid_server/)
  assert.equal(f.brandingRequests.length, 1)
})

test('new account IDs are exactly the stable user ID and remain unchanged across server address changes', async t => {
  const f = fixture(t)
  const a = await f.login(oldServer)
  const b = await f.login(newServer)
  assert.equal(a.account.id, userId)
  assert.equal(b.account.id, userId)
  assert.equal(b.account.server.url, newServer.url)
  assert.equal(f.readIndex().accounts.length, 1)
  assert.equal(f.accounts.profileDir(userId), join(f.dir, 'profiles', userId))
  assert.deepEqual(f.opened, [oldServer.url + '/oauth/authorize?state=fixture', newServer.url + '/oauth/authorize?state=fixture'], 'main opens the authorize page in the system browser')
  // 凭据由运行时写进 profile，main 只记登录态与数据密钥
  assert.deepEqual(f.logins.map(login => login.profileDir), [f.accounts.profileDir(userId), f.accounts.profileDir(userId)])
  assert.equal(f.logins[0].dataKey, f.accounts.getDataKey(userId))
  assert.deepEqual(Object.keys(f.readAuth(userId)).sort(), ['dataKey', 'loggedIn', 'machineId', 'server', 'user'])
  assert.equal(existsSync(f.runtimeCredentials(userId)), true)
})

test('legacy account ID, profile files and data key survive re-login through a new URL', async t => {
  const f = fixture(t)
  const legacyId = '0123456789abcdef'
  f.seed(legacyId)
  const history = join(f.dir, 'profiles', legacyId, 'history.json')
  writeFileSync(history, '{"preserved":true}')
  let before = false
  f.accounts.setBeforeAccountUpdate(async id => {
    assert.equal(id, legacyId)
    assert.equal(f.readAuth(id).server.url, oldServer.url)
    assert.equal(f.logins.length, 0, 'the runtime bound to the old address stops before the new credentials are saved')
    before = true
  })
  const result = await f.login(newServer)
  assert.equal(before, true)
  assert.equal(result.account.id, legacyId)
  assert.equal(f.readIndex().currentId, legacyId)
  assert.equal(f.readAuth(legacyId).server.url, newServer.url)
  assert.equal(f.accounts.getDataKey(legacyId), 'data-key')
  assert.equal(f.accounts.accountMachineId(legacyId), legacyMachineId)
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}')
  assert.equal(existsSync(join(f.dir, 'profiles', userId)), false)
  // 凭据写进旧 profile，用它原来的数据密钥
  assert.deepEqual(f.logins, [{ server: newServer.url, lang: 'zh-CN', profileDir: f.accounts.profileDir(legacyId), dataKey: 'data-key' }])
})

test('保留旧账号目录后重新登录仍使用原私钥所在目录，完整删除后使用新设备', async t => {
  const f = fixture(t)
  const retained = '0123456789abcdef'
  f.seed(retained)
  await f.handlers.get('accounts:remove')({}, retained, false)
  f.accounts.reloadAccounts()
  f.setUser({ id: retained, name: 'Other' })
  await assert.rejects(f.login(newServer), { code: ErrorCode.accountIdConflict })
  f.setUser({ id: userId, name: 'User' })
  const again = await f.login(newServer)
  assert.equal(again.account.id, retained)
  assert.equal(f.accounts.accountMachineId(retained), legacyMachineId)
  assert.equal(f.accounts.getDataKey(retained), 'data-key')
  await f.handlers.get('accounts:remove')({}, retained, true)
  f.accounts.reloadAccounts()
  assert.equal((await f.login(newServer)).account.id, userId)
  assert.notEqual(f.accounts.accountMachineId(userId), legacyMachineId)
})

test('删除旧安装的账号数据后，托管 runtime 以新设备 ID 启动', async t => {
  const f = fixture(t)
  const legacyId = '0123456789abcdef'
  f.seed(legacyId)
  assert.equal(f.accounts.accountMachineId(legacyId), legacyMachineId)
  await f.handlers.get('accounts:remove')({}, legacyId, true)
  f.accounts.reloadAccounts()
  const { account } = await f.login(oldServer)
  const { createRuntimeInit } = loadModule(join(desktop, 'runtime-handshake.ts'), {
    electron: { app: { getSystemLocale: () => 'zh-CN' } },
    './accounts': f.accounts,
    './prefs': { readPrefs: () => ({ locale: 'zh-CN' }) },
    './os-info': { deviceName: () => 'test-host', osName: () => 'windows', osVersion: () => '10' },
  })
  const init = createRuntimeInit(account, f.accounts.getDataKey(account.id), 'app://monkeyai')
  assert.equal(init.userId, userId)
  assert.equal(init.machineId, f.readAuth(account.id).machineId)
  assert.notEqual(init.machineId, legacyMachineId)
  assert.notEqual(init.dataKey, 'data-key')
})

test('same-address re-login keeps the runtime running and asks it to re-read its credentials; different users stay isolated', async t => {
  const f = fixture(t)
  f.seed(userId)
  const stopped = [], reloaded = []
  f.accounts.setBeforeAccountUpdate(async id => { stopped.push(id) })
  f.accounts.setReloadCredentialsHook(async (id, server) => { reloaded.push([id, server]); return true })
  await f.login(oldServer)
  assert.deepEqual(stopped, [], 'token expiry re-login must not interrupt running work')
  assert.deepEqual(reloaded, [[userId, oldServer.url]])
  assert.equal(f.accounts.getDataKey(userId), 'data-key')
  f.setUser({ id: otherId, name: 'Other' })
  const result = await f.login(oldServer)
  assert.equal(result.account.id, otherId)
  assert.deepEqual(stopped, [], 'a new account has no runtime to stop')
  assert.equal(f.readIndex().accounts.length, 2)
  assert.notEqual(f.accounts.getDataKey(otherId), 'data-key', 'every profile has its own data key')
  assert.equal(f.logins.at(-1).profileDir, f.accounts.profileDir(otherId))
  // 换了地址：运行时连着旧地址，先停掉
  await f.login(newServer)
  assert.deepEqual(stopped, [otherId])
})

test('account validation accepts new UUIDs and old IDs but rejects traversal and unknown removals', async t => {
  const f = fixture(t)
  await f.login(oldServer)
  const switched = await f.handlers.get('accounts:switch')({}, userId)
  assert.equal(switched.account.id, userId)
  for (const invalid of ['', '../outside', '/absolute', 'a/b', '..', 'a\\b']) assert.equal(bridge.isAccountId(invalid), false)
  assert.equal(bridge.isAccountId('0123456789abcdef'), true)
  assert.throws(() => f.accounts.profileDir('../outside'))
  await assert.rejects(f.handlers.get('accounts:remove')({}, 'unknown-account'))
  assert.equal(f.readIndex().accounts.length, 1)
})

test('account removal with local data stops its runtime, revokes its credentials and deletes the profile', async t => {
  const f = fixture(t)
  await f.login(oldServer)
  const target = f.accounts.profileDir(userId)
  const managed = join(target, 'workspaces', 'chat-test')
  mkdirSync(managed, { recursive: true })
  writeFileSync(join(managed, '计划.md'), 'managed workspace')
  const external = join(f.dir, 'project-outside-profile')
  mkdirSync(external)
  writeFileSync(join(external, '计划.md'), 'external project')
  writeFileSync(join(target, 'projects.json'), JSON.stringify([{ id: 'external', name: 'Project', cwd: external, createdAt: '2026-01-01T00:00:00Z' }]))
  f.setUser({ id: otherId, name: 'User' })
  await f.login(newServer)
  const oldDevice = f.accounts.accountMachineId(userId)
  const otherDevice = f.accounts.accountMachineId(otherId)
  assert.notEqual(oldDevice, otherDevice)
  const otherDraft = join(f.accounts.profileDir(otherId), 'drafts.json')
  const otherBook = JSON.stringify({ sessions: {}, newSessions: { default: { text: '保留此草稿', files: [] } } })
  writeFileSync(otherDraft, otherBook)
  let stopped = false
  f.accounts.setBeforeAccountUpdate(async id => {
    assert.equal(id, userId)
    assert.equal(existsSync(f.accounts.profileDir(id)), true)
    stopped = true
  })
  const removals = []
  f.accounts.setBeforeAccountRemoval(async (id, deleteData) => { removals.push([id, deleteData]) })
  await f.handlers.get('accounts:remove')({}, userId, true)
  assert.equal(stopped, true)
  assert.deepEqual(removals, [[userId, true]], 'the hosts are told the data goes too')
  assert.deepEqual(f.logouts, [{ profileDir: f.accounts.profileDir(userId), dataKey: f.logins[0].dataKey, server: oldServer.url }])
  assert.equal(existsSync(f.accounts.profileDir(userId)), false)
  assert.equal(existsSync(join(managed, '计划.md')), false)
  assert.equal(readFileSync(join(external, '计划.md'), 'utf8'), 'external project')
  assert.equal(readFileSync(otherDraft, 'utf8'), otherBook)
  assert.equal(f.readIndex().currentId, otherId)
  f.accounts.reloadAccounts()
  f.setUser({ id: userId, name: 'User' })
  await f.login(oldServer)
  const newDevice = f.accounts.accountMachineId(userId)
  assert.match(newDevice, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(newDevice, oldDevice)
  assert.notEqual(f.accounts.getDataKey(userId), f.logins[0].dataKey)
  f.accounts.reloadAccounts()
  assert.equal(f.accounts.accountMachineId(userId), newDevice)
  assert.equal(f.accounts.accountMachineId(otherId), otherDevice)
})

// 移除账号默认保留本机数据：账号从索引摘掉、凭证作废，profile 原地留着，同一用户（accountId 就是 user.id）再登录回到同一个 profile
test('account removal keeps the profile by default: credentials go, the data key stays, and the same user logs back into it', async t => {
  const f = fixture(t)
  await f.login(oldServer)
  const history = join(f.dir, 'profiles', userId, 'runtime', 'history.json')
  const draft = join(f.accounts.profileDir(userId), 'drafts.json')
  const book = JSON.stringify({ sessions: {}, newSessions: { default: { text: 'نسخة محفوظة', files: [] } } })
  writeFileSync(draft, book)
  writeFileSync(history, '{"preserved":true}')
  const dataKey = f.accounts.getDataKey(userId)
  const machineId = f.accounts.accountMachineId(userId)
  await f.handlers.get('auth:logout')({})
  assert.equal(readFileSync(draft, 'utf8'), book)
  await f.login(oldServer)
  const logoutsBeforeRemoval = f.logouts.length
  let stopped = false
  f.accounts.setBeforeAccountUpdate(async () => { stopped = true })
  const removals = []
  f.accounts.setBeforeAccountRemoval(async (id, deleteData) => { removals.push([id, deleteData]) })
  const list = await f.handlers.get('accounts:remove')({}, userId)
  assert.equal(stopped, true, 'the runtime of the removed account is stopped either way')
  assert.deepEqual(removals, [[userId, false]])
  assert.deepEqual(list, { accounts: [], currentId: null })
  assert.equal(f.readIndex().currentId, null)
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}', 'runtime data stays on disk')
  const auth = f.readAuth(userId)
  assert.equal(auth.loggedIn, false)
  assert.deepEqual(f.logouts.slice(logoutsBeforeRemoval), [{ profileDir: f.accounts.profileDir(userId), dataKey, server: oldServer.url }], 'the runtime credentials are revoked with the data key')
  assert.equal(existsSync(f.runtimeCredentials(userId)), false, 'the runtime copy goes too')
  assert.equal(f.accounts.getDataKey(userId), dataKey, 'the data key survives so the kept data stays readable')
  f.accounts.reloadAccounts()
  const again = await f.login(oldServer)
  assert.equal(f.accounts.accountMachineId(userId), machineId)
  assert.equal(again.account.id, userId)
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}')
  assert.equal(readFileSync(draft, 'utf8'), book)
  assert.equal(f.accounts.getDataKey(userId), dataKey)
  // 第二个参数只认布尔，省略按保留
  assert.throws(() => f.handlers.get('accounts:remove')({}, userId, 'yes'), /invalid_request/)
  assert.equal(f.readIndex().accounts.length, 1)
})

test('cancelling while stopping a previous runtime prevents late login credentials from being saved', async t => {
  const f = fixture(t)
  f.seed(userId)
  let resume, started
  const stopped = new Promise(resolve => { started = resolve })
  let reconciled = false
  f.accounts.setAccountChangeListener(() => {
    assert.equal(f.readIndex().accounts[0].server.url, oldServer.url)
    reconciled = true
  })
  f.accounts.setBeforeAccountUpdate(() => { started(); return new Promise(resolve => { resume = resolve }) })
  const pending = f.login(newServer)
  const rejected = assert.rejects(pending, /login_cancelled/)
  await stopped
  f.handlers.get('auth:cancelLogin')({})
  resume()
  await rejected
  assert.equal(reconciled, true)
  assert.equal(f.readAuth(userId).server.url, oldServer.url)
  assert.equal(f.readAuth(userId).loggedIn, true)
  assert.equal(f.readIndex().accounts[0].server.url, oldServer.url)
  assert.deepEqual(f.logins, [], 'the runtime never got a save instruction')
})

test('a login started while a logout is still revoking waits for it, so the logout does not delete the new credentials', async t => {
  const f = fixture(t)
  f.seed(userId)
  let release
  const revoking = new Promise(resolve => { release = resolve })
  let logoutDone = false
  // 运行时撤销得慢（最多 10 秒），最后没能确认：main 再跑 logout 子命令、兜底删文件
  f.accounts.setLogoutHook(async () => { await revoking; return false })
  const logout = f.handlers.get('auth:logout')({}).then(() => { logoutDone = true })
  await new Promise(resolve => setImmediate(resolve))
  const login = f.login(oldServer)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(f.logins.length, 0, 'the login waits for the logout instead of running beside it')
  release()
  await logout
  const status = await login
  assert.equal(logoutDone, true)
  assert.equal(f.logouts.length, 1)
  assert.equal(f.logins.length, 1)
  assert.equal(existsSync(f.runtimeCredentials(userId)), true, 'the credentials the new login wrote survive')
  assert.equal(f.readIndex().currentId, userId, 'the logout finishing does not clear the account the login just chose')
  assert.equal(f.readAuth(userId).loggedIn, true)
  assert.equal(status.loggedIn, true)
})

test('a login still waiting its turn gives way to a later account operation instead of opening the browser', async t => {
  const f = fixture(t)
  f.seed(userId)
  let release
  const revoking = new Promise(resolve => { release = resolve })
  f.accounts.setLogoutHook(async () => { await revoking; return true })
  const first = f.handlers.get('auth:logout')({})
  await new Promise(resolve => setImmediate(resolve))
  const login = f.login(oldServer)
  const rejected = assert.rejects(login, /login_cancelled/)
  const second = f.handlers.get('auth:logout')({})
  release()
  await first
  await rejected
  await second
  assert.deepEqual(f.opened, [], 'the superseded login never opened the browser')
  assert.equal(f.logins.length, 0)
})

test('cancelling a login that is still waiting its turn drops it before it opens the browser', async t => {
  const f = fixture(t)
  f.seed(userId)
  let release
  const revoking = new Promise(resolve => { release = resolve })
  f.accounts.setLogoutHook(async () => { await revoking; return true })
  const logout = f.handlers.get('auth:logout')({})
  await new Promise(resolve => setImmediate(resolve))
  const login = f.login(oldServer)
  const rejected = assert.rejects(login, /login_cancelled/)
  await f.handlers.get('auth:cancelLogin')({})
  release()
  await logout
  await rejected
  assert.deepEqual(f.opened, [], 'the cancelled login never opened the browser')
  assert.equal(f.logins.length, 0)
  // 取消之后再登录照常
  await f.login(oldServer)
  assert.equal(f.logins.length, 1)
})

test('unavailable secure storage prevents login and new data keys but still permits local logout', async t => {
  const f = fixture(t)
  f.seed(userId)
  const original = f.readAuth(userId)
  const storageCode = f.credentials.isWsl() ? ErrorCode.wslSecureStorageUnavailable
    : process.platform === 'linux' ? ErrorCode.linuxSecureStorageUnavailable : ErrorCode.secureStorageUnavailable
  f.setStorageAvailable(false)
  await assert.rejects(f.login(newServer), {code: storageCode})
  assert.throws(() => f.accounts.getDataKey(userId), {code: storageCode})
  assert.deepEqual(f.readAuth(userId), original)
  t.mock.method(console, 'warn', () => {})
  await f.handlers.get('auth:logout')({})
  assert.equal(f.readIndex().currentId, null)
  assert.equal(f.readAuth(userId).loggedIn, false)
  assert.deepEqual(f.readAuth(userId).dataKey, original.dataKey)
  assert.deepEqual(f.logouts, [], 'without the data key the runtime cannot revoke anything')
  assert.equal(existsSync(f.runtimeCredentials(userId)), false, 'the credentials file is deleted regardless')
})

test('only an explicit login requests storage help; background key retries stay silent after dismissal', async t => {
  const f = fixture(t)
  f.seed(userId)
  let notices = 0
  f.accounts.setLoginStorageUnavailableHandler(() => { notices++ })
  const storageCode = f.credentials.isWsl() ? ErrorCode.wslSecureStorageUnavailable
    : process.platform === 'linux' ? ErrorCode.linuxSecureStorageUnavailable : ErrorCode.secureStorageUnavailable
  f.setStorageAvailable(false)
  await assert.rejects(f.login(newServer), {code: storageCode})
  assert.equal(notices, 1)
  // runtime 的每次后台连接都调用 getDataKey；关闭指引后继续重试也不能重新弹窗。
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.throws(() => f.accounts.getDataKey(userId), {code: storageCode})
    assert.throws(() => f.credentials.sealString('fixture-key'), {code: storageCode})
  }
  assert.equal(notices, 1)
  await assert.rejects(f.login(newServer), {code: storageCode})
  assert.equal(notices, 2, 'an explicit retry can reopen the guide')
  f.setStorageAvailable(true)
  await f.login(newServer)
  assert.equal(notices, 2, 'a healthy login stays silent')
})

test('logout lets the running runtime revoke first; otherwise the logout subcommand does it with the data key', async t => {
  const f = fixture(t)
  f.seed(userId)
  const order = []
  f.accounts.setLogoutHook(async () => { order.push(existsSync(f.runtimeCredentials(userId)) ? 'runtime asked while its file exists' : 'too late'); return true })
  await f.handlers.get('auth:logout')({})
  assert.deepEqual(order, ['runtime asked while its file exists'])
  assert.equal(existsSync(f.runtimeCredentials(userId)), false, 'the runtime may be down: main removes its file anyway')
  assert.equal(f.readAuth(userId).loggedIn, false)
  assert.deepEqual(f.logouts, [], 'the runtime confirmed: nothing left for main to revoke')
  // runtime 没能确认（没起来、崩溃退避中、超时）：main 用数据密钥让 logout 子命令替它撤销
  f.seed(userId)
  f.accounts.setLogoutHook(async () => false)
  await f.handlers.get('auth:logout')({})
  assert.deepEqual(f.logouts, [{ profileDir: join(f.dir, 'profiles', userId), dataKey: 'data-key', server: oldServer.url }])
  assert.equal(existsSync(f.runtimeCredentials(userId)), false)
  // 移除账号同样撤销
  f.seed(userId)
  await f.handlers.get('accounts:remove')({}, userId, false)
  assert.equal(f.logouts.length, 2)
  assert.equal(existsSync(f.runtimeCredentials(userId)), false)
})

test('登录失败跨 IPC 保留恢复原因，取消、超时与本机凭据错误使用稳定错误码', async t => {
  const f = fixture(t)
  for (const [language,reason] of [['zh-CN','network_error'],['en-US','network_error'],['ja-JP','oauth_discovery_failed'],['ar','me_500']]) {
    f.setLocale(language)
    f.setLoginFailure(Object.assign(new Error(reason), {name:'LoginError',reason}))
    await assert.rejects(f.login(oldServer), {message:'login_failed: '+reason})
  }
  f.setLoginFailure(new CodedError(ErrorCode.credentialsUnreadable))
  await assert.rejects(f.login(oldServer), {code:ErrorCode.credentialsUnreadable})
  f.setLoginFailure(new CodedError(ErrorCode.loginTimeout))
  await assert.rejects(f.login(oldServer), error => error.message === 'login_timeout')
  f.setLoginFailure(new CodedError(ErrorCode.loginCancelled))
  await assert.rejects(f.login(oldServer), error => error.message === 'login_cancelled')
  assert.equal(f.accounts.currentAccount(), null)
  assert.deepEqual(f.logins, [])
})

test('credentials the old main kept in auth.json stay sealed until the runtime takes them over; the account stays signed in', async t => {
  const f = fixture(t)
  const tokens = { accessToken: 'stale-access', refreshToken: 'stale-refresh', expiresAt: '2030-01-01T00:00:00.000Z' }
  const key = { id: 'key-1', api_key: 'stale-gateway', key_prefix: 'mk', scopes: [], expires_at: null }
  f.seed(userId, oldServer, { tokens: f.credentials.sealString(JSON.stringify(tokens)), gatewayKey: f.credentials.sealString(JSON.stringify(key)) })
  f.accounts.setupAccounts()
  assert.deepEqual(f.accounts.legacyCredentials(userId), { tokens, gatewayKey: key }, 'handed to the runtime on its first start')
  assert.equal(f.readAuth(userId).loggedIn, true)
  assert.equal(f.accounts.getDataKey(userId), 'data-key')
  f.accounts.dropLegacyCredentials(userId)
  const auth = f.readAuth(userId)
  assert.equal(auth.tokens, undefined)
  assert.equal(auth.gatewayKey, undefined)
  assert.equal(auth.loggedIn, true)
  assert.equal(f.accounts.getDataKey(userId), 'data-key')
  assert.equal(f.accounts.legacyCredentials(userId), null)
})

test('multiple legacy profiles for the same user are preserved and the selected profile is reused', () => {
  const rows = ['old-one', 'old-two'].map(id => ({ id, user: { id: userId, name: 'User' }, server: oldServer, lastUsedAt: '' }))
  assert.equal(bridge.resolveAccountId(rows, userId, 'old-two'), 'old-two')
  assert.equal(rows.length, 2)
  assert.throws(() => bridge.resolveAccountId([{ ...rows[0], id: otherId }], otherId, null))
})

test('browser host also reuses its account after a server URL change', async t => {
  const saved = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete globalThis.localStorage })
  const host = bridge.createBrowserHost()
  const a = await host.login(oldServer)
  const b = await host.login(newServer)
  assert.equal(a.account.id, b.account.id)
  assert.equal((await host.listAccounts()).accounts.length, 1)
  assert.equal((await host.getAuthStatus()).account.server.url, newServer.url)
})

test('runtime supervisor restarts for an address change while retaining the same profile', async t => {
  const { EventEmitter } = require('node:events')
  let account = { id: userId, user: { id: userId, name: 'User' }, server: oldServer, lastUsedAt: '' }
  const children = []
  let beforeUpdate
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    stdin = { lines: [], ended: false, write(data) { this.lines.push(String(data)); return true }, end() { this.ended = true }, on() {} }
    exitCode = null
    signalCode = null
    kill() { queueMicrotask(() => { if (this.exitCode === null) { this.exitCode = 0; this.emit('exit', 0) } }); return true }
  }
  const electron = { app: { getLocale: () => 'zh-CN', getSystemLocale: () => 'zh-CN', isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: () => {} }, ipcMain: { handle: () => {} }, BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null } }
  const accounts = { currentAccount: () => account, profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key', accountMachineId: () => legacyMachineId, legacyCredentials: () => null, dropLegacyCredentials: () => {}, setAccountChangeListener: () => {}, setBeforeAccountUpdate: fn => { beforeUpdate = fn }, setLogoutHook: () => {}, setReloadCredentialsHook: () => {} }
  const dependencies = { electron, './os-info': { deviceName: () => 'test-host', osName: () => 'linux', osVersion: () => '6.0.0' }, './prefs': { readPrefs: () => ({}) }, 'node:child_process': { spawn: (_bin, args) => { const child = new Child(); child.args = args; children.push(child); return child } }, './accounts': accounts, './runtime-bin': { runtimeBin: () => '/bin/monkeyai-runtime', engineBin: () => undefined }, './runtime-env': loadModule(join(desktop, 'runtime-env.ts')), './server-addresses': { resolutionEnv: async () => ({}) }, './browser/setup': { activateBrowserRuntime: async () => undefined, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, '@monkeyai/capability-kit': { CapabilityHost: class { connect() {} disconnect() {} refresh() {} } }, './logging': { runtimeOutputLogger: () => ({ write() {}, flush() {} }), writeLog() {} }, './device-windows': loadModule(join(desktop, 'device-windows.ts')), './device-connections': loadModule(join(desktop, 'device-connections.ts')), './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) }
  dependencies['./runtime-handshake'] = loadModule(join(desktop, 'runtime-handshake.ts'), dependencies)
  const runtime = loadModule(join(desktop, 'runtime.ts'), dependencies)
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  t.after(async () => { if (account) { account = null; await runtime.syncRuntimeToAccount() } })
  await runtime.syncRuntimeToAccount()
  await runtime.syncRuntimeToAccount()
  assert.equal(children.length, 1)
  account = { ...account, server: newServer }
  await runtime.syncRuntimeToAccount()
  assert.equal(children.length, 2)
  assert.equal(children[0].stdin.ended, true)
  // 旧进程还在退出时报来的 ready 不算数
  children[0].stdout.emit('data', Buffer.from('{"event":"ready","port":52011}\n'))
  assert.equal(runtime.runtimeStatus(), 'starting')
  assert.deepEqual(children[0].args, children[1].args)
  assert.equal(JSON.parse(children[1].stdin.lines[0]).serverUrl, newServer.url)
  await beforeUpdate(userId)
  assert.equal(children[1].stdin.ended, true)
  assert.equal(runtime.runtimeStatus(), 'stopped')
})

test('old data is deleted after a data move only when every profile key, including removed accounts, still opens', t => {
  const f = fixture(t)
  assert.equal(f.accounts.dataKeysReadable(), true, 'no profiles means there is nothing to protect')
  f.seed(userId)
  assert.equal(f.accounts.dataKeysReadable(), true)
  // 移除账号时保留的 profile 不在索引里，重新登录要复用它的数据密钥
  mkdirSync(join(f.dir, 'profiles', otherId), { recursive: true })
  writeFileSync(join(f.dir, 'profiles', otherId, 'auth.json'), JSON.stringify({ loggedIn: false, dataKey: f.credentials.sealString('kept-key') }))
  writeFileSync(join(f.dir, 'accounts.json'), JSON.stringify({ accounts: [], currentId: null, lastServer: null }))
  f.accounts.reloadAccounts()
  f.setStorageAvailable(false)
  assert.equal(f.accounts.dataKeysReadable(), false, 'a key that cannot be opened keeps the old data')
  f.setStorageAvailable(true)
  // 无法确认损坏账号的密钥时保留旧数据，避免删除唯一可恢复的副本。
  mkdirSync(join(f.dir, 'profiles', 'broken'), { recursive: true })
  writeFileSync(join(f.dir, 'profiles', 'broken', 'auth.json'), '{not json')
  assert.equal(f.accounts.dataKeysReadable(), false)
})

test('runtime 证书错误保留原因码，不创建已登录账号', async t => {
  const f = fixture(t)
  f.setLoginFailure(Object.assign(new Error('TLS failed'), { name: 'LoginError', reason: ErrorCode.certificateUntrusted }))
  await assert.rejects(f.login(oldServer), { code: ErrorCode.certificateUntrusted })
  assert.equal(f.accounts.currentAccount(), null)
})


test('打开工作区只接受绝对目录，文件路径不会被执行', async t => {
  const f = fixture(t)
  await f.handlers.get('shell:openDirectory')({}, f.dir)
  assert.deepEqual(f.opened, [f.dir])
  const file = join(f.dir, 'document.txt')
  writeFileSync(file, 'fixture')
  await assert.rejects(f.handlers.get('shell:openDirectory')({}, file), /invalid_path/)
  assert.throws(() => f.handlers.get('shell:openDirectory')({}, 'relative'), /invalid_path/)
  assert.deepEqual(f.opened, [f.dir])
})

test('系统默认应用只接收本机普通文档，不打开目录、脚本或指向脚本的链接', async t => {
  const f = fixture(t), open = path => f.handlers.get('shell:openFileInDefaultApp')({}, path)
  const file = join(f.dir, '月报 01.PDF'), directory = join(f.dir, 'folder.pdf'), script = join(f.dir, 'helper.cmd')
  writeFileSync(file, '文档'); mkdirSync(directory); writeFileSync(script, '')
  await open(file)
  assert.throws(() => open('relative.pdf'), /invalid_path/)
  assert.throws(() => open(script), /invalid_path/)
  assert.throws(() => open('//server/share/report.pdf'), /invalid_path/)
  await assert.rejects(open(directory), /invalid_path/)
  await assert.rejects(open(join(f.dir, 'missing.pdf')), /ENOENT/)
  if (process.platform !== 'win32') {
    const alias = join(f.dir, 'linked.txt'); symlinkSync(script, alias)
    await assert.rejects(open(alias), /invalid_path/)
    chmodSync(file, 0o755); await assert.rejects(open(file), /invalid_path/)
  }
  assert.deepEqual(f.opened, [realpathSync.native(file)])
})
