/**
 * [INPUT]: 使用隔离的 safeStorage、平台环境和临时凭据文件。
 * [OUTPUT]: 验证后端选择、写入前置检查与旧密钥迁移。
 * [POS]: 数据密钥边界回归；不读取系统真实密钥库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/credentials.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture(t, platform = 'linux', env = {}, kernelRelease = '6.8.0-generic') {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-credentials-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const values = new Map()
  const switches = new Map()
  const app = { commandLine: { hasSwitch: name => switches.has(name), appendSwitch: (name, value) => switches.set(name, value) } }
  let available = true, backend = 'gnome_libsecret', encryptionFails = false
  const safeStorage = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: value => {
      if (encryptionFails) throw new Error('keychain locked')
      const ciphertext = randomBytes(32)
      values.set(ciphertext.toString('base64'), value)
      return ciphertext
    },
    decryptString: buffer => {
      if (!values.has(buffer.toString('base64'))) throw new Error('cannot decrypt')
      return values.get(buffer.toString('base64'))
    },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => {
    if (id === 'electron') return { app, safeStorage }
    if (id === 'node:os') return { release: () => kernelRelease }
    return require(id)
  }, module.exports, module, { platform, env, pid: process.pid })
  return { api: module.exports, dir, switches, path: join(dir, 'auth.json'), setAvailable: value => { available = value }, setBackend: value => { backend = value }, failEncryption: () => { encryptionFails = true } }
}

test('WSL without a desktop selects libsecret before startup, including launches without WSL environment variables', t => {
  for (const [env, kernelRelease] of [
    [{ WSL_DISTRO_NAME: 'Ubuntu' }, '6.8.0-generic'],
    [{ WSL_INTEROP: '/run/WSL/123_interop' }, '6.8.0-generic'],
    [{}, '6.6.87.2-microsoft-standard-WSL2'],
    [{}, '4.4.0-19041-Microsoft'],
  ]) {
    const f = fixture(t, 'linux', env, kernelRelease)
    f.api.configureSecureStorage()
    assert.equal(f.switches.get('password-store'), 'gnome-libsecret')
    f.setAvailable(false)
    assert.throws(() => f.api.requireSecureStorage(), /WSL.*D-Bus.*托盘/)
    f.setAvailable(true)
    f.setBackend('basic_text')
    assert.throws(() => f.api.sealString('fixture-data-key'), /系统安全存储不可用/)
  }
})

test('storage setup preserves explicit backends, desktop sessions and non-WSL platforms', t => {
  for (const backend of ['kwallet6', 'gnome-libsecret', 'basic', '']) {
    const f = fixture(t, 'linux', { WSL_DISTRO_NAME: 'Ubuntu' })
    f.switches.set('password-store', backend)
    f.api.configureSecureStorage()
    assert.equal(f.switches.get('password-store'), backend)
  }
  for (const env of [
    { XDG_CURRENT_DESKTOP: 'KDE' }, { DESKTOP_SESSION: 'plasma' },
    { KDE_FULL_SESSION: 'true' }, { GNOME_DESKTOP_SESSION_ID: 'session' },
  ]) {
    const f = fixture(t, 'linux', { WSL_DISTRO_NAME: 'Ubuntu', ...env })
    f.api.configureSecureStorage()
    assert.equal(f.switches.size, 0)
  }
  for (const [platform, env] of [['linux', {}], ['win32', { WSL_DISTRO_NAME: 'Ubuntu' }], ['darwin', {}]]) {
    const f = fixture(t, platform, env)
    f.api.configureSecureStorage()
    assert.equal(f.switches.size, 0)
    f.setAvailable(false)
    assert.throws(() => f.api.requireSecureStorage(), error => !error.message.includes('WSL'))
  }
})

test('data key writes fail closed without secure storage, including Linux basic_text and unknown backends', t => {
  const f = fixture(t)
  f.setAvailable(false)
  assert.throws(() => f.api.sealString('fixture-data-key'), /系统安全存储不可用/)
  assert.throws(() => f.api.requireSecureStorage(), /系统安全存储不可用/)
  f.setAvailable(true)
  for (const backend of ['basic_text', 'unknown']) {
    f.setBackend(backend)
    assert.throws(() => f.api.sealString('fixture-data-key'), /系统安全存储不可用/)
    assert.equal(f.api.openString({ cipher: 'none', data: Buffer.from('fixture-data-key').toString('base64') }), null)
  }
  assert.deepEqual(readdirSync(f.dir), [])
})

test('supported Linux backends and native macOS/Windows storage round-trip through safeStorage', t => {
  const linux = fixture(t)
  for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
    linux.setBackend(backend)
    const sealed = linux.api.sealString('fixture-data-key')
    assert.equal(sealed.cipher, 'safeStorage')
    assert.equal(linux.api.openString(sealed), 'fixture-data-key')
  }
  for (const platform of ['darwin', 'win32']) {
    const f = fixture(t, platform)
    f.setBackend('unknown')
    assert.equal(f.api.openString(f.api.sealString('fixture')), 'fixture')
    f.failEncryption()
    assert.throws(() => f.api.sealString('fixture'), /keychain locked/)
  }
})

// 旧版本的 main 自己登录，token 与网关密钥暂存在 auth.json 里等着交给运行时；登录搬进运行时后这份副本作废，迁移时丢掉
test('legacy files are atomically re-encrypted: the data key survives and the tokens and gateway key the old main kept stay sealed until the runtime takes them over', t => {
  const f = fixture(t)
  const plain = value => ({ cipher: 'none', data: Buffer.from(value).toString('base64') })
  const file = { loggedIn: true, user: { id: 'fixture' }, server: { url: 'https://fixture.invalid' }, tokens: plain('{"accessToken":"fixture-access","refreshToken":"fixture-refresh","expiresAt":"2030-01-01T00:00:00.000Z"}'), dataKey: plain('original-data-key'), gatewayKey: plain('{"id":"key-1","api_key":"fixture-gateway"}') }
  writeFileSync(f.path, JSON.stringify(file))
  const result = f.api.readAuthFile(f.path)
  assert.equal(f.api.openString(result.dataKey), 'original-data-key')
  assert.deepEqual(Object.keys(result).sort(), ['dataKey', 'gatewayKey', 'loggedIn', 'server', 'tokens', 'user'])
  assert.equal(result.loggedIn, true, 'the account stays signed in; the runtime takes the credentials over on its first start')
  const disk = readFileSync(f.path, 'utf8')
  assert.equal(disk.includes('fixture-access'), false, 'legacy fields are re-sealed with safeStorage, not left in the old format')
  assert.equal(disk.includes('fixture-gateway'), false)
  assert.equal(disk.includes(file.dataKey.data), false)
  assert.equal(disk.includes('"none"'), false)
  assert.deepEqual(JSON.parse(disk), result)
  assert.deepEqual(f.api.readAuthFile(f.path), result)
  assert.equal(readFileSync(f.path, 'utf8'), disk, 'a second read changes nothing')
  if (process.platform !== 'win32') assert.equal(statSync(f.path).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(f.dir), ['auth.json'])
  // 交接给运行时的是解开后的 JSON；运行时就绪后去掉，数据密钥不动
  assert.deepEqual(f.api.readLegacyCredentials(f.path), { tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: '2030-01-01T00:00:00.000Z' }, gatewayKey: { id: 'key-1', api_key: 'fixture-gateway' } })
  f.api.dropLegacyCredentials(f.path)
  const dropped = readFileSync(f.path, 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(dropped)).sort(), ['dataKey', 'loggedIn', 'server', 'user'])
  assert.equal(f.api.openString(JSON.parse(dropped).dataKey), 'original-data-key')
  assert.equal(f.api.readLegacyCredentials(f.path), null)
  f.api.dropLegacyCredentials(f.path)
  assert.equal(readFileSync(f.path, 'utf8'), dropped, 'nothing to drop leaves the file alone')
  // 形状不对或解不开的旧字段不交接；解不开的在迁移时丢掉
  writeFileSync(f.path, JSON.stringify({ ...JSON.parse(dropped), tokens: plain('{"accessToken":"only"}'), gatewayKey: plain('"text"') }))
  assert.equal(f.api.readLegacyCredentials(f.path), null)
  writeFileSync(f.path, JSON.stringify({ ...JSON.parse(dropped), tokens: { cipher: 'none', data: '%%%bad%%%' } }))
  assert.equal('tokens' in f.api.readAuthFile(f.path), false)
  // 不迁移的读取原样返回，不碰文件
  writeFileSync(f.path, JSON.stringify(file))
  assert.deepEqual(f.api.readAuthFile(f.path, false), file)
  assert.equal(readFileSync(f.path, 'utf8'), JSON.stringify(file))
})

test('locked storage, corrupt legacy keys and migration failures preserve the existing file', t => {
  const f = fixture(t)
  const original = JSON.stringify({ loggedIn: true, dataKey: { cipher: 'none', data: Buffer.from('original-key').toString('base64') } })
  writeFileSync(f.path, original)
  f.setAvailable(false)
  assert.deepEqual(f.api.readAuthFile(f.path), JSON.parse(original))
  assert.equal(readFileSync(f.path, 'utf8'), original)
  f.setAvailable(true)
  f.failEncryption()
  assert.throws(() => f.api.readAuthFile(f.path), /credentials_unreadable/)
  assert.equal(readFileSync(f.path, 'utf8'), original)
  const corrupt = JSON.stringify({ dataKey: { cipher: 'none', data: '%%%bad%%%' } })
  writeFileSync(f.path, corrupt)
  // 解不开的旧格式密文与钥匙串锁定无法区分，都以 credentials_locked 报告
  assert.throws(() => f.api.readAuthFile(f.path), /credentials_locked/)
  assert.equal(readFileSync(f.path, 'utf8'), corrupt)
  assert.deepEqual(readdirSync(f.dir), ['auth.json'])
  assert.equal(f.api.readAuthFile(join(f.dir, 'missing.json')), null)
})

test('unversioned safeStorage records migrate without replacing their data key', t => {
  const f = fixture(t)
  const { version, ...legacy } = f.api.sealString('original-key')
  writeFileSync(f.path, JSON.stringify({ loggedIn: false, dataKey: legacy }))
  const result = f.api.readAuthFile(f.path)
  assert.equal(result.dataKey.version, 1)
  assert.equal(f.api.openString(result.dataKey), 'original-key')
  assert.notEqual(result.dataKey.data, legacy.data)
})
