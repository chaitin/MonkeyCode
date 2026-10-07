import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const otherId = '00000000-0000-4000-8000-000000000020'
const oldServer = { kind: 'private', url: 'https://old.invalid' }
const newServer = { kind: 'private', url: 'https://new.invalid' }
const tokenSet = label => ({ accessToken: `${label}-access`, refreshToken: `${label}-refresh`, expiresAt: '2099-01-01T00:00:00Z' })

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(bridgePath, {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-accounts-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const handlers = new Map()
  let storageAvailable = true
  // IPC 只接受主窗口主 frame；测试里的 handler 调用统一注入这个可信事件
  const webContents = { mainFrame: {}, isDestroyed: () => false, postMessage: () => {} }
  const window = { webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { getPath: () => dir, on: () => {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args.slice(1))) },
    BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null) },
    shell: {},
    safeStorage: { isEncryptionAvailable: () => storageAvailable, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString('utf8') },
  }
  const ipc = loadModule(join(desktop, 'ipc.ts'), { electron })
  const credentials = loadModule(join(desktop, 'credentials.ts'), { electron })
  let user = { id: userId, name: 'User' }
  let tokens = tokenSet('login')
  const revoked = []
  const oauth = { loginWithBrowser: async () => ({ user, tokens }), cancelLogin: () => {}, discoverEndpoints: async url => ({ revoke: url + '/oauth/revoke' }), revokeToken: async (_endpoints, token) => { revoked.push(token) } }
  // runtime 的凭据文件由 main 兜底撤销：记下用的数据密钥，像真的那样删掉文件
  const revokedStored = []
  const identity = { revokeStoredCredentials: async ({ profileDir, dataKey }) => { revokedStored.push({ profileDir, dataKey: dataKey.toString('base64') }); rmSync(join(profileDir, 'credentials.enc.json'), { force: true }) } }
  const accounts = loadModule(join(desktop, 'accounts.ts'), { electron, '@monkeyai/host-bridge': bridge, './credentials': credentials, './oauth': oauth, './ipc': ipc, '@monkeyai/runtime/identity': identity })
  accounts.setupAccounts()
  const authPath = id => join(dir, 'profiles', id, 'auth.json')
  const readAuth = id => JSON.parse(readFileSync(authPath(id), 'utf8'))
  const readIndex = () => JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))
  const seed = (id, server = oldServer, oldTokens = tokenSet('old')) => {
    const account = { id, server, user: { id: userId, name: 'Old name' }, lastUsedAt: '2026-01-01T00:00:00Z' }
    mkdirSync(join(dir, 'profiles', id), { recursive: true })
    writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ accounts: [account], currentId: id, lastServer: server }))
    writeFileSync(authPath(id), JSON.stringify({ loggedIn: true, server, user: account.user, tokens: credentials.sealTokens(oldTokens), dataKey: credentials.sealString('data-key'), gatewayKey: credentials.sealString(JSON.stringify({ id: 'gateway-id', api_key: 'old-gateway' })) }))
    // 账号状态常驻内存，绕过模块直接写盘后要显式重载
    accounts.reloadAccounts()
  }
  // runtime 保管的凭据文件；main 只在退出登录、移除账号时兜底删它
  const runtimeCredentials = id => join(dir, 'profiles', id, 'credentials.enc.json')
  return { dir, accounts, handlers, credentials, ipc, event, seed, readAuth, readIndex, revoked, revokedStored, runtimeCredentials, login: server => handlers.get('auth:login')({}, server), setUser: value => { user = value }, setTokens: value => { tokens = value }, setStorageAvailable: value => { storageAvailable = value } }
}

test('new account IDs are exactly the stable user ID and remain unchanged across server address changes', async t => {
  const f = fixture(t)
  const a = await f.login(oldServer)
  const b = await f.login(newServer)
  assert.equal(a.account.id, userId)
  assert.equal(b.account.id, userId)
  assert.equal(b.account.server.url, newServer.url)
  assert.equal(f.readIndex().accounts.length, 1)
  assert.equal(f.accounts.profileDir(userId), join(f.dir, 'profiles', userId))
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
    before = true
  })
  const result = await f.login(newServer)
  assert.equal(before, true)
  assert.equal(result.account.id, legacyId)
  assert.equal(f.readIndex().currentId, legacyId)
  assert.equal(f.readAuth(legacyId).server.url, newServer.url)
  assert.equal(f.accounts.getDataKey(legacyId), 'data-key')
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}')
  assert.equal(existsSync(join(f.dir, 'profiles', userId)), false)
  // 网关密钥不带到新地址；新 token 等着交给 runtime
  assert.deepEqual(f.accounts.credentialHandoff(legacyId).credentials, { server: newServer.url, tokens: tokenSet('login') })
})

test('same-address re-login preserves gateway credentials and restarts the runtime only when it cannot take the tokens live, different users stay isolated', async t => {
  const f = fixture(t)
  f.seed(userId)
  const stopped = []
  f.accounts.setBeforeAccountUpdate(async id => { stopped.push(id) })
  await f.login(oldServer)
  assert.deepEqual(stopped, [userId], 'no ready runtime to hand the tokens to: it is stopped and gets the new ones at its next start')
  assert.equal(f.accounts.credentialHandoff(userId).credentials.gatewayKey.api_key, 'old-gateway')
  f.setUser({ id: otherId, name: 'Other' })
  const result = await f.login(oldServer)
  assert.equal(result.account.id, otherId)
  assert.deepEqual(stopped, [userId], 'a new account has no runtime to stop')
  assert.equal(f.readIndex().accounts.length, 2)
  assert.equal(f.accounts.credentialHandoff(otherId).credentials.gatewayKey, undefined)
  assert.equal(f.accounts.getDataKey(userId), 'data-key')
})

test('re-login with a ready runtime hands the tokens over live: no restart, no copy in auth.json, stale copies revoked', async t => {
  const f = fixture(t)
  f.seed(userId)
  const stopped = [], handed = []
  f.accounts.setBeforeAccountUpdate(async id => { stopped.push(id) })
  f.accounts.setCredentialsHook(async (id, credentials) => { handed.push([id, credentials]); return true })
  f.setTokens(tokenSet('fresh'))
  const result = await f.login(oldServer)
  assert.equal(result.account.id, userId)
  assert.deepEqual(handed, [[userId, { server: oldServer.url, tokens: tokenSet('fresh') }]])
  assert.deepEqual(stopped, [], 'the runtime keeps running')
  assert.equal(f.readAuth(userId).tokens, undefined, 'the runtime owns the tokens now')
  assert.equal(f.readAuth(userId).loggedIn, true)
  assert.deepEqual(f.revoked.sort(), ['old-access', 'old-refresh'], 'tokens that were still waiting in auth.json are superseded and revoked')
  assert.equal(f.accounts.credentialHandoff(userId).credentials.gatewayKey.api_key, 'old-gateway')
  // 换了地址：不能交给连着旧地址的 runtime，照旧停掉它
  await f.login(newServer)
  assert.deepEqual(stopped, [userId])
  assert.deepEqual(handed.length, 1)
})

test('credentials are handed to the runtime once: release drops the host copy unless a newer login replaced it', async t => {
  const f = fixture(t)
  f.seed(userId)
  const first = f.accounts.credentialHandoff(userId)
  assert.deepEqual(first.credentials, { server: oldServer.url, tokens: tokenSet('old'), gatewayKey: { id: 'gateway-id', api_key: 'old-gateway' } })
  first.release()
  assert.equal(f.accounts.credentialHandoff(userId), null)
  assert.equal(f.readAuth(userId).tokens, undefined)
  assert.equal(f.readAuth(userId).gatewayKey, undefined)
  assert.equal(f.readAuth(userId).loggedIn, true)
  assert.equal(f.accounts.getDataKey(userId), 'data-key')
  // 交出去以后 auth.json 里没有 token，账号照样算登录着，切回去不用重新登录
  const switched = await f.handlers.get('accounts:switch')({}, userId)
  assert.equal(switched.account.id, userId)
  // runtime 起来之前又登录了一次：旧的 release 不能删掉新 token
  await f.login(oldServer)
  const second = f.accounts.credentialHandoff(userId)
  f.setTokens(tokenSet('newer'))
  await f.login(oldServer)
  second.release()
  assert.equal(f.accounts.credentialHandoff(userId).credentials.tokens.accessToken, 'newer-access')
  // 钥匙串锁着：解不开就不启动，而不是把空凭据交出去
  f.setStorageAvailable(false)
  assert.throws(() => f.accounts.credentialHandoff(userId), /credentials_locked/)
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

test('account removal with local data stops its runtime before deleting the profile', async t => {
  const f = fixture(t)
  await f.login(oldServer)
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
  assert.equal(existsSync(f.accounts.profileDir(userId)), false)
})

// 移除账号默认保留本机数据：账号从索引摘掉、凭证作废，profile 原地留着，同一用户（accountId 就是 user.id）再登录回到同一个 profile
test('account removal keeps the profile by default: credentials go, the data key stays, and the same user logs back into it', async t => {
  const f = fixture(t)
  await f.login(oldServer)
  const history = join(f.dir, 'profiles', userId, 'runtime', 'history.json')
  writeFileSync(history, '{"preserved":true}')
  const dataKey = f.accounts.getDataKey(userId)
  let stopped = false
  f.accounts.setBeforeAccountUpdate(async () => { stopped = true })
  const removals = []
  f.accounts.setBeforeAccountRemoval(async (id, deleteData) => { removals.push([id, deleteData]) })
  writeFileSync(f.runtimeCredentials(userId), '{"version":1}')
  const list = await f.handlers.get('accounts:remove')({}, userId)
  assert.equal(stopped, true, 'the runtime of the removed account is stopped either way')
  assert.deepEqual(removals, [[userId, false]])
  assert.deepEqual(list, { accounts: [], currentId: null })
  assert.equal(f.readIndex().currentId, null)
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}', 'runtime data stays on disk')
  const auth = f.readAuth(userId)
  assert.equal(auth.loggedIn, false)
  assert.equal(auth.tokens, undefined, 'credentials are gone like after a logout')
  assert.equal(auth.gatewayKey, undefined)
  assert.equal(existsSync(f.runtimeCredentials(userId)), false, 'the runtime copy goes too')
  assert.equal(f.accounts.getDataKey(userId), dataKey, 'the data key survives so the kept data stays readable')
  const again = await f.login(oldServer)
  assert.equal(again.account.id, userId)
  assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}')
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
  assert.equal(f.readIndex().accounts[0].server.url, oldServer.url)
  assert.equal(f.credentials.openTokens(f.readAuth(userId).tokens).accessToken, 'old-access')
})

test('unavailable secure storage prevents login and new data keys but still permits local logout', async t => {
  const f = fixture(t)
  f.seed(userId)
  const original = f.readAuth(userId)
  f.setStorageAvailable(false)
  await assert.rejects(f.login(newServer), /系统安全存储不可用/)
  assert.throws(() => f.accounts.getDataKey(userId), /系统安全存储不可用/)
  assert.deepEqual(f.readAuth(userId), original)
  await f.handlers.get('auth:logout')({})
  assert.equal(f.readIndex().currentId, null)
  assert.equal(f.readAuth(userId).tokens, undefined)
  assert.deepEqual(f.readAuth(userId).dataKey, original.dataKey)
})

test('logout lets the runtime revoke first, then removes every local copy and revokes tokens it never received', async t => {
  const f = fixture(t)
  f.seed(userId)
  writeFileSync(f.runtimeCredentials(userId), '{"version":1}')
  const order = []
  f.accounts.setLogoutHook(async () => { order.push(existsSync(f.runtimeCredentials(userId)) ? 'runtime asked while its file exists' : 'too late'); return true })
  await f.handlers.get('auth:logout')({})
  assert.deepEqual(order, ['runtime asked while its file exists'])
  assert.equal(existsSync(f.runtimeCredentials(userId)), false, 'the runtime may be down: main removes its file anyway')
  assert.equal(f.readAuth(userId).loggedIn, false)
  assert.deepEqual(f.revoked.sort(), ['old-access', 'old-refresh'], 'tokens still waiting in auth.json are revoked by main')
  assert.deepEqual(f.revokedStored, [], 'the runtime confirmed: nothing left for main to revoke')
  f.seed(userId)
  f.accounts.credentialHandoff(userId).release()
  f.revoked.length = 0
  await f.handlers.get('auth:logout')({})
  assert.deepEqual(f.revoked, [], 'tokens the runtime holds are its own to revoke')
  // runtime 没能确认（没起来、崩溃退避中、超时）：main 用数据密钥打开它的凭据文件替它撤销
  f.seed(userId)
  f.accounts.credentialHandoff(userId).release()
  writeFileSync(f.runtimeCredentials(userId), '{"version":1}')
  f.accounts.setLogoutHook(async () => false)
  await f.handlers.get('auth:logout')({})
  assert.deepEqual(f.revokedStored, [{ profileDir: join(f.dir, 'profiles', userId), dataKey: Buffer.from('data-key', 'base64').toString('base64') }])
  assert.equal(existsSync(f.runtimeCredentials(userId)), false)
  // 移除账号同样撤销
  f.seed(userId)
  writeFileSync(f.runtimeCredentials(userId), '{"version":1}')
  await f.handlers.get('accounts:remove')({}, userId, false)
  assert.equal(f.revokedStored.length, 2)
  assert.equal(existsSync(f.runtimeCredentials(userId)), false)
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
    messages = []
    killed = false
    postMessage(value) { this.messages.push(value) }
    kill() { this.killed = true; queueMicrotask(() => this.emit('exit', 0)); return true }
  }
  const electron = { app: { isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: () => {} }, ipcMain: { handle: () => {} }, BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, utilityProcess: { fork: (_entry, args) => { const child = new Child(); child.args = args; children.push(child); return child } } }
  const accounts = { currentAccount: () => account, profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key', credentialHandoff: () => null, setAccountChangeListener: () => {}, setBeforeAccountUpdate: fn => { beforeUpdate = fn }, setLogoutHook: () => {}, setCredentialsHook: () => {} }
  const runtime = loadModule(join(desktop, 'runtime.ts'), { electron, '@monkeyai/runtime?modulePath': { default: 'runtime-entry' }, './accounts': accounts, './browser/setup': { activateBrowserRuntime: async () => undefined, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, '@monkeyai/capability-kit': { CapabilityHost: class { connect() {} disconnect() {} refresh() {} } }, './paths': { resourcesDir: '/unused' }, './runtime-debug': { runtimeDebugArguments: () => [] }, './logging': { runtimeOutputLogger: () => ({ write() {}, flush() {} }) }, './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) })
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  t.after(async () => { if (account) { account = null; await runtime.syncRuntimeToAccount() } })
  await runtime.syncRuntimeToAccount()
  await runtime.syncRuntimeToAccount()
  assert.equal(children.length, 1)
  account = { ...account, server: newServer }
  await runtime.syncRuntimeToAccount()
  assert.equal(children.length, 2)
  assert.equal(children[0].killed, true)
  // 旧进程还在退出时报来的 ready 不算数
  children[0].emit('message', { type: 'ready', http: { port: 52011, token: 'stale' } })
  assert.equal(runtime.runtimeStatus(), 'starting')
  assert.deepEqual(children[0].args, children[1].args)
  assert.equal(children[1].messages[0].serverUrl, newServer.url)
  await beforeUpdate(userId)
  assert.equal(children[1].killed, true)
  assert.equal(runtime.runtimeStatus(), 'stopped')
})
