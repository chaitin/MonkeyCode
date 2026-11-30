/**
 * [INPUT]: 依赖账号与凭据模块、AES-GCM、Electron 替身与可注入的文件系统故障。
 * [OUTPUT]: 验证浏览器查询与打开的请求归属、并发合并和迟到查询拒绝、账号缓存、旧密钥迁移、新旧目录的设备 ID、失钥保护、删除中断与迁移清理拒绝空密钥。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 账号索引与登录态常驻内存：热路径不读盘，数据密钥的迁移只在启动和登录时发生，退出登录不覆盖并发的账号切换。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const realFs = require('node:fs')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const bridgePath = fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url))
const userId = '00000000-0000-4000-8000-000000000010'
const legacyMachineId = '20000000-0000-4000-8000-000000000001'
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
  const webContents = { mainFrame: { processId: 1, routingId: 2, url: 'monkeyai://app/login' }, isDestroyed: () => false, send() {} }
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
  const loginTargets = []
  const cli = {
    LoginError: class LoginError extends Error {},
    runLogin: async ({ target }) => { const user = { id: userId, name: 'User' }; const chosen = await target(user); loginTargets.push(chosen); realFs.writeFileSync(join(chosen.profileDir, 'credentials.enc.json'), '{"fixture":true}'); return user },
    runLogout: async () => {},
  }
  const accounts = loadModule(join(desktop, 'accounts.ts'), { './server-certificates': { fetchWithServerCertificate: (input, init) => modernPlatformFixture(electron).desktopPlatform().fetch(input, init) }, electron, 'node:fs': fs, '@monkeyai/host-bridge': bridge, './credentials': credentials, './ipc': ipc, './runtime-cli': cli, './app-links': { desktopReturnURL: () => undefined }, './prefs': { machineId: () => legacyMachineId, readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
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
  return { dir, fs, accounts, handlers, cli, credentials, reads, seed, readAuth, readIndex, loginTargets, call: (name, ...args) => handlers.get(name)(null, ...args) }
}

test('当前登录链接的并发查询和打开分别合并，登录结束后拒绝迟到结果', async t => {
  const f = fixture(t)
  f.accounts.setupAccounts()
  const url = server.url + '/oauth/authorize?state=current&code_challenge=test'
  const authorized = Promise.withResolvers()
  const finishLogin = Promise.withResolvers()
  const runLogin = f.cli.runLogin
  f.cli.runLogin = async options => {
    options.authorize(url)
    authorized.resolve()
    await finishLogin.promise
    return runLogin(options)
  }
  const opened = []
  f.cli.openLoginBrowser = (address, signal, id) => {
    opened.push([address, id])
    return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  }
  const browsers = [{ id: 'safari', name: 'Safari', isDefault: false }]
  const queries = []
  f.cli.listLoginBrowsers = () => {
    const query = Promise.withResolvers()
    queries.push(query)
    return query.promise
  }
  const list = address => f.call('auth:listLoginBrowsers', address)
  const choose = address => f.call('auth:chooseLoginBrowser', address, 'safari')
  await assert.rejects(list(url), /invalid_request/)
  await assert.rejects(choose(url), /invalid_request/)
  const login = f.call('auth:login', server, 'picker-test')
  await authorized.promise
  await assert.rejects(choose(url + '&extra=1'), /invalid_request/)
  await assert.rejects(list(url + '&extra=1'), /invalid_request/)
  const firstList = list(url)
  const reopenedList = list(url)
  assert.equal(queries.length, 1, '同一授权链接的并发查询只启动一个系统进程')
  queries[0].resolve(browsers)
  assert.deepEqual(await Promise.all([firstList, reopenedList]), [browsers, browsers])
  const lateList = assert.rejects(list(url), /invalid_request/)
  assert.equal(queries.length, 2, '上次查询结束后可以重新读取系统候选项')
  const first = choose(url)
  const second = choose(url)
  assert.deepEqual(opened, [[url, 'safari']])
  finishLogin.resolve()
  assert.equal((await login).loggedIn, true)
  queries[1].resolve(browsers)
  await lateList
  await Promise.all([first, second])
  await assert.rejects(list(url), /invalid_request/)
  await assert.rejects(choose(url), /invalid_request/)
})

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

// 当前与历史版本都用 profile 数据密钥保护这些文件；普通目录和明文数据不构成阻断条件。
const encryptedFiles = [
  'credentials.enc.json', 'device.enc.json', 'mcp.enc.json', 'gateway.enc.json',
  'runtime/ohmyagent/connectors/user/local.enc.json',
]

test('missing keys never initialize over current or legacy encrypted profile data', async t => {
  for (const relative of encryptedFiles) {
    for (const missing of ['auth', 'dataKey']) {
      await t.test(`${relative}: missing ${missing}`, async t => {
        const f = fixture(t)
        const profile = f.accounts.profileDir(userId)
        const path = join(profile, relative), authPath = join(profile, 'auth.json')
        mkdirSync(dirname(path), { recursive: true })
        const bytes = Buffer.from('existing encrypted data must survive')
        writeFileSync(path, bytes)
        const auth = JSON.stringify({ loggedIn: false, user: { id: userId }, server })
        if (missing === 'dataKey') writeFileSync(authPath, auth)
        f.accounts.setupAccounts()
        assert.throws(() => f.accounts.getDataKey(userId), /credentials_unreadable/)
        await assert.rejects(f.call('auth:login', server), {code:'credentials_unreadable'})
        assert.deepEqual(f.loginTargets, [], 'cannot hand a replacement key to the login writer')
        assert.deepEqual(readFileSync(path), bytes)
        if (missing === 'auth') assert.equal(existsSync(authPath), false)
        else assert.equal(readFileSync(authPath, 'utf8'), auth)
        assert.equal(f.accounts.currentAccount(), null)
        assert.equal(f.accounts.dataKeysReadable(), false)
      })
    }
  }
})

test('new accounts and older unencrypted profiles still initialize normally', async t => {
  for (const previous of ['absent', 'empty', 'interrupted', 'plaintext', 'plaintextWithoutAuth']) {
    await t.test(previous, async t => {
      const f = fixture(t)
      const profile = f.accounts.profileDir(userId)
      if (previous !== 'absent') mkdirSync(profile, { recursive: true })
      if (previous === 'interrupted') writeFileSync(join(profile, 'auth.json.123.tmp'), '{')
      const history = join(profile, 'runtime', 'history.json')
      const hasHistory = previous.startsWith('plaintext')
      if (hasHistory) {
        mkdirSync(dirname(history), { recursive: true })
        writeFileSync(history, '{"preserved":true}')
        if (previous === 'plaintext') writeFileSync(join(profile, 'auth.json'), JSON.stringify({ loggedIn: false, user: { id: userId }, server }))
      }
      f.accounts.setupAccounts()
      assert.equal(f.accounts.dataKeysReadable(), true)
      const result = await f.call('auth:login', server)
      assert.equal(result.loggedIn, true)
      const key = f.accounts.getDataKey(userId)
      assert.equal(Buffer.from(key, 'base64').length, 32)
      assert.equal(f.loginTargets[0].dataKey, key)
      f.accounts.reloadAccounts()
      assert.equal(f.accounts.getDataKey(userId), key)
      assert.equal(f.accounts.dataKeysReadable(), true)
      if (hasHistory) {
        assert.equal(readFileSync(history, 'utf8'), '{"preserved":true}')
        assert.equal(f.accounts.accountMachineId(userId), legacyMachineId)
      } else {
        assert.equal(f.accounts.accountMachineId(userId), f.readAuth(userId).machineId)
        assert.notEqual(f.accounts.accountMachineId(userId), legacyMachineId)
      }
    })
  }
})

test('损坏的账号设备 ID 阻止登录并保留原文件', async t => {
  const f = fixture(t)
  f.seed([userId, otherId], otherId)
  const path = join(f.accounts.profileDir(userId), 'auth.json')
  const original = JSON.stringify({ ...f.readAuth(userId), machineId: 'invalid' })
  writeFileSync(path, original)
  f.accounts.setupAccounts()
  await assert.rejects(f.call('auth:login', server), { code: 'credentials_unreadable' })
  assert.deepEqual(f.loginTargets, [])
  assert.equal(readFileSync(path, 'utf8'), original)
  assert.equal((await f.call('accounts:list')).accounts.length, 2)
  await f.call('accounts:remove', userId, true)
  assert.equal(f.accounts.currentAccount().id, otherId)
  assert.equal((await f.call('auth:login', server)).account.id, userId)
  assert.notEqual(f.accounts.accountMachineId(userId), legacyMachineId)
})

test('existing encrypted data stays readable across relogin and retained-account removal', async t => {
  for (const legacy of [false, true]) {
    await t.test(legacy ? 'legacy key' : 'current key', async t => {
      const f = fixture(t)
      f.seed([userId], userId)
      const key = randomBytes(32), nonce = randomBytes(12)
      const auth = f.readAuth(userId)
      auth.dataKey = legacy
        ? { cipher: 'none', data: Buffer.from(key.toString('base64')).toString('base64') }
        : f.credentials.sealString(key.toString('base64'))
      const profile = f.accounts.profileDir(userId)
      writeFileSync(join(profile, 'auth.json'), JSON.stringify(auth))
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const ciphertext = Buffer.concat([cipher.update('existing device identity'), cipher.final(), cipher.getAuthTag()])
      const path = join(profile, 'device.enc.json')
      const device = JSON.stringify({ version: 1, nonce: nonce.toString('base64'), ciphertext: ciphertext.toString('base64') })
      writeFileSync(path, device)
      f.accounts.setupAccounts()
      await f.call('auth:login', server)
      await f.call('accounts:remove', userId, false)
      await f.call('auth:login', server)
      f.accounts.reloadAccounts()
      const restored = Buffer.from(f.accounts.getDataKey(userId), 'base64')
      assert.deepEqual(restored, key)
      assert.equal(readFileSync(path, 'utf8'), device)
      const decipher = createDecipheriv('aes-256-gcm', restored, nonce)
      decipher.setAuthTag(ciphertext.subarray(-16))
      assert.equal(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString(), 'existing device identity')
    })
  }
})

test('a failed profile deletion cannot turn surviving device data into a new-key profile', async t => {
  const f = fixture(t)
  f.seed([userId], userId)
  const profile = f.accounts.profileDir(userId), authPath = join(profile, 'auth.json')
  const device = join(profile, 'device.enc.json')
  writeFileSync(device, 'old device ciphertext')
  f.accounts.setupAccounts()
  const remove = f.fs.rmSync
  f.fs.rmSync = (path, options) => {
    if (path === profile && options?.recursive) {
      rmSync(authPath)
      throw Object.assign(new Error('injected partial deletion'), { code: 'EPERM' })
    }
    return rmSync(path, options)
  }
  await assert.rejects(f.call('accounts:remove', userId, true), /injected partial deletion/)
  f.accounts.reloadAccounts()
  await assert.rejects(f.call('auth:login', server), {code:'credentials_unreadable'})
  assert.equal(existsSync(authPath), false)
  assert.equal(readFileSync(device, 'utf8'), 'old device ciphertext')
  assert.deepEqual(f.loginTargets, [])
  assert.equal(f.accounts.dataKeysReadable(), false)
  assert.equal(f.accounts.currentAccount(), null)
  assert.deepEqual((await f.call('accounts:list')).accounts.map(a => a.id), [userId])
  f.fs.rmSync = remove
  await f.call('accounts:remove', userId, true)
  assert.equal((await f.call('auth:login', server)).account.id, userId)
  assert.notEqual(f.accounts.accountMachineId(userId), legacyMachineId)
})

test('unreadable paths and malformed auth keep original data and block migration cleanup', async t => {
  for (const failure of ['permission', 'invalid auth']) {
    await t.test(failure, async t => {
      const f = fixture(t)
      const profile = f.accounts.profileDir(userId)
      mkdirSync(profile, { recursive: true })
      if (failure === 'permission') {
        f.fs.lstatSync = path => {
          if (path === join(profile, 'device.enc.json')) throw Object.assign(new Error('injected access denied'), { code: 'EACCES' })
          return realFs.lstatSync(path)
        }
      } else writeFileSync(join(profile, 'auth.json'), '{not json')
      f.accounts.setupAccounts()
      assert.throws(() => f.accounts.getDataKey(userId), /credentials_unreadable/)
      assert.equal(f.accounts.dataKeysReadable(), false)
      if (failure === 'permission') assert.equal(existsSync(join(profile, 'auth.json')), false)
      else assert.equal(readFileSync(join(profile, 'auth.json'), 'utf8'), '{not json')
    })
  }
})

test('an empty unwrapped key cannot authorize deleting the old data location', async t => {
  for (const legacy of [false, true]) {
    await t.test(legacy ? 'legacy key' : 'current key', t => {
      const f = fixture(t)
      const profile = f.accounts.profileDir(userId)
      mkdirSync(profile, { recursive: true })
      const original = JSON.stringify({ loggedIn: false, dataKey: legacy ? { cipher: 'none', data: '' } : f.credentials.sealString('') })
      writeFileSync(join(profile, 'auth.json'), original)
      f.accounts.setupAccounts()
      assert.throws(() => f.accounts.getDataKey(userId), /credentials_locked/)
      assert.equal(f.accounts.dataKeysReadable(), false, 'cleanup must not accept a key that runtime startup rejects')
      assert.equal(readFileSync(join(profile, 'auth.json'), 'utf8'), original)
    })
  }
})
