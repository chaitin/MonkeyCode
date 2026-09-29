import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const code = ts.transpileModule(readFileSync(join(desktop, 'chrome-login.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const module = { exports: {} }
new Function('require', 'exports', 'module', code)(require, module.exports, module)
const { hostKeys, decryptCookieValue } = module.exports

test('chrome cookie import matches the page host and its parent domains', () => {
  assert.deepEqual(hostKeys('design-prompt.app.baizhi.cloud'), ['design-prompt.app.baizhi.cloud', '.app.baizhi.cloud', '.baizhi.cloud'])
  assert.deepEqual(hostKeys('example.com'), ['example.com'])
})

test('chrome v10 cookies decrypt with the safe-storage key', () => {
  const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update('session-token'), cipher.final()])
  assert.equal(decryptCookieValue(key, encrypted), 'session-token')
  assert.equal(decryptCookieValue(key, randomBytes(8)), undefined)
})

test('chrome AES-GCM cookies decrypt with the profile key', () => {
  const key = randomBytes(32)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([cipher.update('session-token'), cipher.final(), cipher.getAuthTag()])
  assert.equal(decryptCookieValue(key, Buffer.concat([Buffer.from('v10'), nonce, body])), 'session-token')
})
