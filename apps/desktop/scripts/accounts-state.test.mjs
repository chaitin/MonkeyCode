import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 账号索引与登录态常驻内存：热路径不读盘，凭据迁移只在启动和登录时发生，退出登录不覆盖并发的账号切换。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const realFs = require('node:fs')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const otherId = '00000000-0000-4000-8000-000000000020'
const server = { kind: 'private', url: 'https://server.invalid' }
const tokenSet = label => ({ accessToken: `${label}-access`, refreshToken: `${label}-refresh`, expiresAt: '2099-01-01T00:00:00Z' })
const tick = () => new Promise(resolve => setImmediate(resolve))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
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
  const window = { webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { getPath: () => dir, on: () => {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, (...args) => fn(event, ...args.slice(1))) },
    BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null) },
    shell: {},
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString('utf8') },
  }
  const ipc = loadModule(join(desktop, 'ipc.ts'), { electron })
  const credentials = loadModule(join(desktop, 'credentials.ts'), { electron, 'node:fs': fs })
  const oauth = { loginWithBrowser: async () => ({ user: { id: userId, name: 'User' }, tokens: tokenSet('login') }), cancelLogin: () => {}, discoverEndpoints: async url => ({ token: url + '/oauth/token' }), revokeToken: async () => {} }
  const accounts = loadModule(join(desktop, 'accounts.ts'), { electron, 'node:fs': fs, '@monkeyai/host-bridge': bridge, './credentials': credentials, './oauth': oauth, './ipc': ipc })
  const authPath = id => join(dir, 'profiles', id, 'auth.json')
  const readAuth = id => JSON.parse(realFs.readFileSync(authPath(id), 'utf8'))
  const readIndex = () => JSON.parse(realFs.readFileSync(join(dir, 'accounts.json'), 'utf8'))
  const plain = value => ({ cipher: 'none', data: Buffer.from(value).toString('base64') })
  const seed = (ids, currentId, { legacy = false } = {}) => {
    const rows = ids.map(id => ({ id, server, user: { id, name: 'User ' + id.slice(-2) }, lastUsedAt: '2026-01-01T00:00:00Z' }))
    realFs.writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ accounts: rows, currentId, lastServer: server }))
    for (const row of rows) {
      mkdirSync(join(dir, 'profiles', row.id), { recursive: true })
      const tokens = legacy ? plain(JSON.stringify(tokenSet(row.id.slice(-2)))) : credentials.sealTokens(tokenSet(row.id.slice(-2)))
      realFs.writeFileSync(authPath(row.id), JSON.stringify({ loggedIn: true, server, user: row.user, tokens, dataKey: credentials.sealString('data-key-' + row.id.slice(-2)) }))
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
  assert.equal(f.accounts.credentialHandoff(userId).credentials.tokens.accessToken, '10-access')
  assert.equal(f.reads.count, 0, 'account state and login state are served from memory')
  f.accounts.credentialHandoff(userId).release()
  assert.equal(f.accounts.credentialHandoff(userId), null)
  assert.equal(f.accounts.isLoggedIn(userId), true, 'handing the tokens to the runtime keeps the account signed in')
  assert.equal(f.reads.count, 0, 'writes update the memory copy instead of re-reading the file')
  assert.equal(JSON.parse(readFileSync(join(f.accounts.profileDir(userId), 'auth.json'), 'utf8')).tokens, undefined)
})

test('legacy credentials migrate at startup for the current account and at login, but not on ordinary reads', t => {
  const f = fixture(t)
  f.seed([userId, otherId], userId, { legacy: true })
  const untouched = readFileSync(join(f.accounts.profileDir(otherId), 'auth.json'), 'utf8')
  f.accounts.setupAccounts()
  assert.equal(f.readAuth(userId).tokens.cipher, 'safeStorage', 'the current account is upgraded once at startup')
  assert.equal(f.accounts.isLoggedIn(otherId), true)
  assert.equal(f.accounts.getDataKey(otherId), 'data-key-20')
  assert.equal(readFileSync(join(f.accounts.profileDir(otherId), 'auth.json'), 'utf8'), untouched, 'other accounts keep their file until they log in')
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
  resume()
  const result = await pending
  assert.equal(result.account?.id, otherId, 'the logout result reflects the account selected meanwhile')
  assert.equal(f.readIndex().currentId, otherId)
  assert.equal(f.readAuth(userId).loggedIn, false, 'the account that logged out lost its tokens')
  assert.equal(f.readAuth(userId).tokens, undefined)
  assert.equal(f.credentials.openTokens(f.readAuth(otherId).tokens).accessToken, '20-access', 'the other account keeps its tokens')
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
