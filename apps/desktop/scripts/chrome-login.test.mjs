import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const code = ts.transpileModule(readFileSync(join(desktop, 'chrome-login.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const module = { exports: {} }
new Function('require', 'exports', 'module', code)(require, module.exports, module)
const { hostKeys, decryptCookieValue, readProfileCookies } = module.exports

test('chrome cookie import matches the page host and its parent domains', () => {
  assert.deepEqual(hostKeys('design-prompt.app.baizhi.cloud'), ['design-prompt.app.baizhi.cloud', '.design-prompt.app.baizhi.cloud', '.app.baizhi.cloud', '.baizhi.cloud'])
  assert.deepEqual(hostKeys('example.com'), ['example.com', '.example.com'])
})

test('chrome v10 cookies decrypt with the safe-storage key', () => {
  const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update('session-token'), cipher.final()])
  assert.equal(decryptCookieValue(key, encrypted), 'session-token')
  assert.equal(decryptCookieValue(key, randomBytes(8)), undefined)
})

test('modern Chrome cookie values strip and verify the host digest', () => {
  const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
  const host = '.pinterest.com'
  const plaintext = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from('session-token')])
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update(plaintext), cipher.final()])
  assert.equal(decryptCookieValue(key, encrypted, host, 24), 'session-token')
  assert.equal(decryptCookieValue(key, encrypted, '.example.com', 24), undefined)
})

test('cookie databases convert Chrome microsecond expirations before JavaScript reads them', () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-cookie-test-'))
  const file = join(directory, 'Cookies')
  const db = new DatabaseSync(file)
  const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
  const host = '.pinterest.com'
  const plaintext = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from('session-token')])
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update(plaintext), cipher.final()])
  const expiry = (BigInt(Math.floor(Date.now() / 1000) + 86_400) + 11_644_473_600n) * 1_000_000n
  db.exec(`CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR); INSERT INTO meta VALUES ('version', '24'); CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);`)
  db.prepare(`INSERT INTO cookies VALUES (?, ?, '', ?, '/', ${expiry}, 1, 1, 1)`).run(host, 'auth', encrypted)
  db.close()
  try {
    const cookies = readProfileCookies(new URL('https://www.pinterest.com/'), key, file)
    assert.equal(cookies.length, 1)
    assert.equal(cookies[0].value, 'session-token')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('chrome AES-GCM cookies decrypt with the profile key', () => {
  const key = randomBytes(32)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([cipher.update('session-token'), cipher.final(), cipher.getAuthTag()])
  assert.equal(decryptCookieValue(key, Buffer.concat([Buffer.from('v10'), nonce, body])), 'session-token')
})
