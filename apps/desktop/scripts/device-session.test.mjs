/**
 * [INPUT]: 依赖真实分区命名、现代平台适配、临时存储目录与 Electron 协议替身。
 * [OUTPUT]: 验证短路径、保留数据的分区迁移、设备隔离和两版目录清理。
 * [POS]: 远程窗口的浏览器存储和网络策略回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { deviceKey } from '@monkeyai/protocol'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { tmpdir } from 'node:os'

const require = createRequire(import.meta.url), ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/device-session.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const target = {
  serverId: '10000000-0000-4000-8000-000000000001',
  userId: '10000000-0000-4000-8000-000000000002',
  machineId: '10000000-0000-4000-8000-000000000003',
  transport: 'relay', name: 'Win',
}

function fixture(t, existingRoot) {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), 'monkeyai-device-storage-'))
  if (!existingRoot) t.after(() => rmSync(root, { recursive: true, force: true }))
  const partitions = new Map(), calls = []
  const electron = {
    app: { getPath: name => { assert.equal(name, 'sessionData'); return root } },
    net: { fetch: async () => new Response('') },
    session: {
      fromPartition(key) {
        if (!partitions.has(key)) partitions.set(key, {
          key, protocol: { handle() {} }, fetch: async () => new Response(''),
          closeAllConnections: async () => { calls.push([key, 'connections']) },
          clearStorageData: async () => { calls.push([key, 'storage']) },
          clearCache: async () => { calls.push([key, 'cache']) },
        })
        return partitions.get(key)
      },
    },
  }
  const platform = modernPlatformFixture(electron)
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === '../platform' ? platform : name === './web-security' ? {
    WEB_SCHEME: 'app', resolveWebResource: async () => ({ status: 404 }), isTrustedNavigation: () => false,
  } : name === './design-csp' ? { webContentCsp: () => "default-src 'self'; script-src 'self'" } : require(name), module.exports, module)
  return { root, partitions, calls, ...module.exports }
}

const sha = value => createHash('sha256').update(value).digest('hex')
const legacyName = (account, device = target) => `monkeyai-device-${sha(account)}-${sha(deviceKey(device))}`

test('default Win7 profiles leave room for IndexedDB files under MAX_PATH', t => {
  const f = fixture(t)
  const name = f.deviceSession('account-a', target, 'https://control.test', '/web').key.slice('persist:'.length)
  const databasePath = name => win32.join('C:\\Users\\Administrator\\AppData\\Roaming\\MonkeyAI Legacy', 'Partitions', name, 'IndexedDB', 'app_monkeyai_0.indexeddb.leveldb', 'MANIFEST-000001')
  assert.ok(databasePath(legacyName('account-a')).length >= 260)
  assert.ok(databasePath(name).length < 220)
})

test('opening a device renames the legacy directory before creating its Session and preserves records', t => {
  const f = fixture(t), previous = join(f.root, 'Partitions', legacyName('account-a'))
  mkdirSync(join(previous, 'IndexedDB'), { recursive: true })
  writeFileSync(join(previous, 'IndexedDB', 'pending'), 'unconfirmed submission')
  const selected = f.deviceSession('account-a', target, 'https://control.test', '/web')
  const next = join(f.root, 'Partitions', selected.key.slice('persist:'.length))
  assert.equal(existsSync(previous), false)
  assert.equal(readFileSync(join(next, 'IndexedDB', 'pending'), 'utf8'), 'unconfirmed submission')
  assert.equal(fixture(t, f.root).deviceSession('account-a', target, 'https://control.test', '/web').key, selected.key)
})

test('conflicting or linked partitions fail without discarding records or opening an empty Session', t => {
  const f = fixture(t)
  const selected = f.deviceSession('account-a', target, 'https://control.test', '/web')
  const next = join(f.root, 'Partitions', selected.key.slice('persist:'.length))
  const previous = join(f.root, 'Partitions', legacyName('account-a'))
  for (const [path, value] of [[next, 'new records'], [previous, 'old records']]) {
    mkdirSync(path, { recursive: true }); writeFileSync(join(path, 'pending'), value)
  }
  const reopened = fixture(t, f.root)
  assert.throws(() => reopened.deviceSession('account-a', target, 'https://control.test', '/web'), /device_storage_unavailable/)
  assert.equal(reopened.partitions.size, 0)
  assert.equal(readFileSync(join(next, 'pending'), 'utf8'), 'new records')
  assert.equal(readFileSync(join(previous, 'pending'), 'utf8'), 'old records')
  rmSync(previous, { recursive: true })
  symlinkSync(next, previous, 'junction')
  assert.throws(() => reopened.deviceSession('account-a', target, 'https://control.test', '/web'), /device_storage_unavailable/)
  assert.equal(readFileSync(join(next, 'pending'), 'utf8'), 'new records')
})

test('account removal includes legacy directories without opening or migrating a target first', async t => {
  const f = fixture(t)
  for (const account of ['account-a', 'account-b']) mkdirSync(join(f.root, 'Partitions', legacyName(account)), { recursive: true })
  await f.clearDeviceSessions('account-a')
  assert.deepEqual([...f.partitions.keys()], [`persist:${legacyName('account-a')}`])
  assert.equal(f.calls.length, 3)
})

test('remote UI storage isolates server, account and machine while retaining a target across reopening', t => {
  const f = fixture(t)
  const original = f.deviceSession('account-a', target, 'https://control.test', '/web')
  assert.equal(f.deviceSession('account-a', { ...target, name: 'Renamed' }, 'https://control.test', '/web'), original)
  for (const field of ['serverId', 'userId', 'machineId']) {
    assert.notEqual(f.deviceSession('account-a', { ...target, [field]: '20000000-0000-4000-8000-000000000001' }, 'https://control.test', '/web'), original)
  }
  assert.notEqual(f.deviceSession('account-b', target, 'https://control.test', '/web'), original)
})

test('CSP permits only the selected control origin and keeps script restrictions', t => {
  const { remoteWindowCsp } = fixture(t)
  const html = `<meta http-equiv="Content-Security-Policy" content="script-src 'self'; connect-src 'self' http://127.0.0.1:*">`
  for (const [http, ws] of [['http', 'ws'], ['https', 'wss']]) {
    const modified = remoteWindowCsp(html, `${http}://control.test:9443/deployment`)
    assert.equal(modified, html.replace("connect-src 'self' http://127.0.0.1:*", `connect-src 'self' http://127.0.0.1:* ${http}://control.test:9443 ${ws}://control.test:9443`))
  }
  for (const invalid of ['ftp://control.test', 'file:///control.test', 'ws://control.test', 'https://user:pass@control.test', 'http://user:pass@control.test']) {
    assert.throws(() => remoteWindowCsp(html, invalid), /Invalid remote server/)
  }
})

test('account removal clears opened targets even before Chromium writes a partition directory', async t => {
  const f = fixture(t)
  const own = f.deviceSession('account-a', target, 'https://control.test', '/web')
  f.deviceSession('account-b', target, 'https://control.test', '/web')
  await f.clearDeviceSessions('account-a')
  assert.deepEqual(f.calls, [[own.key, 'connections'], [own.key, 'storage'], [own.key, 'cache']])
})

test('after restarting, account removal finds only its persisted device partitions', async t => {
  const f = fixture(t)
  const first = f.deviceSession('account-a', target, 'https://control.test', '/web').key
  const second = f.deviceSession('account-a', { ...target, serverId: '20000000-0000-4000-8000-000000000001' }, 'https://other.test', '/web').key
  const other = f.deviceSession('account-b', target, 'https://control.test', '/web').key
  for (const name of [first, second, other]) mkdirSync(join(f.root, 'Partitions', name.slice('persist:'.length)), { recursive: true })
  const prefix = first.slice('persist:'.length, -32)
  mkdirSync(join(f.root, 'Partitions', `${prefix}not-a-device`))
  writeFileSync(join(f.root, 'Partitions', prefix + 'e'.repeat(32)), '')
  symlinkSync(join(f.root, 'Partitions', other.slice('persist:'.length)), join(f.root, 'Partitions', prefix + 'f'.repeat(32)), 'junction')
  const restarted = fixture(t, f.root)
  await restarted.clearDeviceSessions('account-a')
  assert.deepEqual([...restarted.partitions.keys()].sort(), [first, second].sort())
  assert.equal(restarted.calls.length, 6)
  for (const key of [first, second]) assert.deepEqual(restarted.calls.filter(call => call[0] === key).map(call => call[1]), ['connections', 'storage', 'cache'])
})

test('clearing rejects newly opened windows and surfaces failures so account removal can be retried', async t => {
  const f = fixture(t)
  const own = f.deviceSession('account-a', target, 'https://control.test', '/web')
  let release
  own.closeAllConnections = () => new Promise(resolve => { release = resolve })
  own.clearStorageData = async () => { throw new Error('storage is locked') }
  const pending = f.clearDeviceSessions('account-a')
  assert.throws(() => f.deviceSession('account-a', target, 'https://control.test', '/web'), /device_target_changed/)
  assert.doesNotThrow(() => f.deviceSession('account-b', target, 'https://control.test', '/web'))
  while (!release) await new Promise(resolve => setImmediate(resolve))
  release()
  await assert.rejects(pending, /storage is locked/)
  assert.equal(f.deviceSession('account-a', target, 'https://control.test', '/web'), own)
  own.closeAllConnections = async () => {}
  own.clearStorageData = async () => {}
  await f.clearDeviceSessions('account-a')
})
