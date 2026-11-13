/**
 * [INPUT]: 依赖账号索引、凭据与主进程模块替身。
 * [OUTPUT]: 验证账号缓存热路径、迁移与并发退出行为。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 账号索引与登录态常驻内存：热路径不读盘，数据密钥的迁移只在启动和登录时发生，退出登录不覆盖并发的账号切换。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const realFs = require('node:fs')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const otherId = '00000000-0000-4000-8000-000000000020'
const server = { kind: 'private', url: 'https://server.invalid' }
const tick = () => new Promise(resolve => setImmediate(resolve))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(bridgePath, { './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))) })

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-account-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reads = { count: 0 }
  const fs = { ...realFs, readFileSync: (...args) => { reads.count++; return realFs.readFileSync(...args) } }
  const handlers = new Map()
  const webContents = { mainFrame: {} }
  const window = { webContents, isMinimized: () => false, show() {}, focus() {} }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { getPath: () => dir, on: () => {}, getLocale: () => 'zh-CN', focus: () => {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, (...args) => fn(event, ...args.slice(1))) },
    BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null), getAllWindows: () => [window] },
    shell: { openExternal: async () => {} },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString('utf8') },
  }
  const ipc = loadModule(join(desktop, 'ipc.ts'), { electron })
  const credentials = loadModule(join(desktop, 'credentials.ts'), { electron, 'node:fs': fs, './secure-storage-backend': loadModule(join(desktop, 'secure-storage-backend.ts')) })
  const cli = {
    LoginError: class LoginError extends Error {},
    runLogin: async ({ target }) => { const user = { id: userId, name: 'User' }; const chosen = await target(user); realFs.writeFileSync(join(chosen.profileDir, 'credentials.enc.json'), '{"fixture":true}'); return user },
    runLogout: async () => {},
  }
  const accounts = loadModule(join(desktop, 'accounts.ts'), { './server-certificates': { fetchWithServerCertificate: (input, init) => modernPlatformFixture(electron).desktopPlatform().fetch(input, init) }, electron, 'node:fs': fs, '@monkeyai/host-bridge': bridge, './credentials': credentials, './ipc': ipc, './runtime-cli': cli, './app-links': { desktopReturnURL: () => undefined }, './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  const authPath = id => join(dir, 'profiles', id, 'auth.json')
  const readAuth = id => JSON.parse(realFs.readFileSync(authPath(id), 'utf8'))
  const readIndex = () => JSON.parse(realFs.readFileSync(join(dir, 'accounts.json'), 'utf8'))
  const plain = value => ({ cipher: 'none', data: Buffer.from(value).toString('base64') })
  const seed = (ids, currentId, { legacy = false } = {}) => {
    const rows = ids.map(id => ({ id, server, user: { id, name: 'User ' + id.slice(-2) }, lastUsedAt: '2026-01-01T00:00:00Z' }))
    realFs.writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ accounts: rows, currentId, lastServer: server }))
    for (const row of rows) {
      mkdirSync(join(dir, 'profiles', row.id), { recursive: true })
      const dataKey = legacy ? plain('data-key-' + row.id.slice(-2)) : credentials.sealString('data-key-' + row.id.slice(-2))
      realFs.writeFileSync(authPath(row.id), JSON.stringify({ loggedIn: true, server, user: row.user, dataKey }))
      realFs.writeFileSync(join(dir, 'profiles', row.id, 'credentials.enc.json'), '{"fixture":true}')
    }
  }
  return { accounts, handlers, credentials, reads, seed, readAuth, readIndex, call: (name, ...args) => handlers.get(name)(null, ...args) }
}

test('the hot path never touches the disk after startup', t => {
  const f = fixture(t)
  f.seed([userId], userId)
  f.accounts.setupAccounts()
  assert.ok(f.reads.count > 0, 'startup reads the index and the current login state once')
  f.reads.count = 0
  for (let i = 0; i < 200; i++) {
    assert.equal(f.accounts.currentAccount().id, userId)
    assert.equal(f.accounts.isLoggedIn(userId), true)
    assert.equal(f.call('auth:status').loggedIn, true)
    assert.equal(f.call('accounts:list').currentId, userId)
    assert.equal(f.accounts.getDataKey(userId), 'data-key-10')
  }
  assert.equal(f.reads.count, 0, 'account state and login state are served from memory')
})

test('legacy data keys migrate at startup for the current account and at login, but not on ordinary reads', async t => {
  const f = fixture(t)
  f.seed([userId, otherId], userId, { legacy: true })
  const untouched = readFileSync(join(f.accounts.profileDir(otherId), 'auth.json'), 'utf8')
  f.accounts.setupAccounts()
  assert.equal(f.readAuth(userId).dataKey.cipher, 'safeStorage', 'the current account is upgraded once at startup')
  assert.equal(f.accounts.isLoggedIn(otherId), true)
  assert.equal(f.accounts.getDataKey(otherId), 'data-key-20')
  assert.equal(readFileSync(join(f.accounts.profileDir(otherId), 'auth.json'), 'utf8'), untouched, 'other accounts keep their file until they log in')
  await f.call('auth:login', server)
  assert.equal(f.readAuth(userId).dataKey.cipher, 'safeStorage')
  assert.equal(f.accounts.getDataKey(userId), 'data-key-10', 'logging in keeps the data key that protects the existing local data')
})

test('logging out while the user switches accounts keeps the newly selected account current', async t => {
  const f = fixture(t)
  f.seed([userId, otherId], userId)
  f.accounts.setupAccounts()
  let resume
  f.accounts.setLogoutHook(() => new Promise(resolve => { resume = resolve }))
  const pending = f.call('auth:logout')
  await tick()
  const switched = await f.call('accounts:switch', otherId)
  assert.equal(switched.account.id, otherId)
  resume(true)
  const result = await pending
  assert.equal(result.account?.id, otherId, 'the logout result reflects the account selected meanwhile')
  assert.equal(f.readIndex().currentId, otherId)
  assert.equal(f.readAuth(userId).loggedIn, false, 'the account that logged out lost its credentials')
  assert.equal(realFs.existsSync(join(f.accounts.profileDir(userId), 'credentials.enc.json')), false)
  assert.equal(realFs.existsSync(join(f.accounts.profileDir(otherId), 'credentials.enc.json')), true, 'the other account keeps its credentials')
  assert.equal(f.accounts.isLoggedIn(userId), false)
  assert.equal(f.accounts.isLoggedIn(otherId), true)
})

test('removing an account drops its cached state and a later reload picks up files written by others', async t => {
  const f = fixture(t)
  f.seed([userId, otherId], userId)
  f.accounts.setupAccounts()
  const removed = await f.call('accounts:remove', otherId)
  assert.deepEqual(removed.accounts.map(account => account.id), [userId])
  assert.equal(f.accounts.isLoggedIn(otherId), false)
  f.seed([userId, otherId], otherId)
  assert.equal(f.accounts.currentAccount().id, userId, 'external writes are invisible until reload')
  f.accounts.reloadAccounts()
  assert.equal(f.accounts.currentAccount().id, otherId)
  assert.equal(f.accounts.isLoggedIn(otherId), true)
})
