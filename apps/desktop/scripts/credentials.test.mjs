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
const tokens = { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: '2099-01-01T00:00:00Z' }

function fixture(t, platform = 'linux') {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-credentials-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const values = new Map()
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
  new Function('require', 'exports', 'module', 'process', code)(id => id === 'electron' ? { safeStorage } : require(id), module.exports, module, { platform, pid: process.pid })
  return { api: module.exports, dir, path: join(dir, 'auth.json'), setAvailable: value => { available = value }, setBackend: value => { backend = value }, failEncryption: () => { encryptionFails = true } }
}

test('credential writes fail closed without secure storage, including Linux basic_text and unknown backends', t => {
  const f = fixture(t)
  f.setAvailable(false)
  assert.throws(() => f.api.sealTokens(tokens), /系统安全存储不可用/)
  assert.throws(() => f.api.sealString('fixture-data-key'), /系统安全存储不可用/)
  f.setAvailable(true)
  for (const backend of ['basic_text', 'unknown']) {
    f.setBackend(backend)
    assert.throws(() => f.api.sealTokens(tokens), /系统安全存储不可用/)
    assert.equal(f.api.openTokens({ cipher: 'none', data: Buffer.from(JSON.stringify(tokens)).toString('base64') }), null)
  }
  assert.deepEqual(readdirSync(f.dir), [])
})

test('supported Linux backends and native macOS/Windows storage round-trip through safeStorage', t => {
  const linux = fixture(t)
  for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
    linux.setBackend(backend)
    const sealed = linux.api.sealTokens(tokens)
    assert.equal(sealed.cipher, 'safeStorage')
    assert.deepEqual(linux.api.openTokens(sealed), tokens)
  }
  for (const platform of ['darwin', 'win32']) {
    const f = fixture(t, platform)
    f.setBackend('unknown')
    assert.equal(f.api.openString(f.api.sealString('fixture')), 'fixture')
    f.failEncryption()
    assert.throws(() => f.api.sealString('fixture'), /keychain locked/)
  }
})

test('legacy credentials are atomically re-encrypted while preserving tokens, gateway data and the original data key', t => {
  const f = fixture(t)
  const plain = value => ({ cipher: 'none', data: Buffer.from(value).toString('base64') })
  const file = { loggedIn: true, user: { id: 'fixture' }, server: { url: 'https://fixture.invalid' }, tokens: plain(JSON.stringify(tokens)), dataKey: plain('original-data-key'), gatewayKey: plain('{"api_key":"fixture-gateway"}') }
  writeFileSync(f.path, JSON.stringify(file))
  const result = f.api.readAuthFile(f.path)
  assert.deepEqual(f.api.openTokens(result.tokens), tokens)
  assert.equal(f.api.openString(result.dataKey), 'original-data-key')
  assert.equal(f.api.openString(result.gatewayKey), '{"api_key":"fixture-gateway"}')
  const disk = readFileSync(f.path, 'utf8')
  assert.equal(disk.includes('fixture-access'), false)
  assert.equal(disk.includes(file.tokens.data), false)
  assert.equal(disk.includes('"none"'), false)
  assert.deepEqual(JSON.parse(disk), result)
  assert.deepEqual(f.api.readAuthFile(f.path), result)
  assert.equal(readFileSync(f.path, 'utf8'), disk)
  if (process.platform !== 'win32') assert.equal(statSync(f.path).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(f.dir), ['auth.json'])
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
