/**
 * [INPUT]: 依赖 Chrome 导入源码、临时档案与 SQLite 数据库。
 * [OUTPUT]: 验证延迟加载、解密、档案选择及 Cookie 筛选。
 * [POS]: 登录态导入回归；模拟缺少 SQLite 的宿主加载主模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const code = ts.transpileModule(readFileSync(join(desktop, 'chrome-login.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const module = { exports: {} }
new Function('require', 'exports', 'module', code)(require, module.exports, module)
const { hostKeys, decryptCookieValue, readChromeCookies, readProfileCookies, chromeProfileSummary } = module.exports

// 只从临时档案目录选择；不访问真实 Chrome 数据。
const firstId = root => chromeProfileSummary(root).profiles[0]?.id
const readSelected = (url, options) => readChromeCookies(url, firstId(options.root), options)

const CHROME_EPOCH_OFFSET = 11_644_473_600

test('缺少 SQLite 的宿主仍能加载模块，读取 Cookie 时才尝试加载', () => {
  const loaded = { exports: {} }
  let attempts = 0
  new Function('require', 'exports', 'module', code)(id => {
    if (id === 'node:sqlite') { attempts++; throw new Error('No such built-in module: node:sqlite') }
    return require(id)
  }, loaded.exports, loaded)
  assert.equal(attempts, 0)
  assert.throws(() => loaded.exports.readProfileCookies(new URL('https://example.com'), Buffer.alloc(0), '/missing'), /No such built-in module/)
  assert.equal(attempts, 1)
})

/** 写一个存放登录态的 Chrome 档案：Cookies（v10 + 主机摘要，schema 24，一天后过期）与 Local State 里的密钥 */
function writeChromeProfile(directory, { key, host, value, encryptedKey, profile = 'Default', profileState }) {
  mkdirSync(join(directory, profile, 'Network'), { recursive: true })
  if (encryptedKey) writeFileSync(join(directory, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey }, profile: profileState }))
  const plaintext = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from(value)])
  const iv = key.length === 32 ? randomBytes(12) : Buffer.alloc(16, ' ')
  const cipher = createCipheriv(key.length === 32 ? 'aes-256-gcm' : 'aes-128-cbc', key, iv)
  const encrypted = Buffer.concat([Buffer.from('v10'), ...(key.length === 32 ? [iv] : []), cipher.update(plaintext), cipher.final(), ...(key.length === 32 ? [cipher.getAuthTag()] : [])])
  const expiry = (BigInt(Math.floor(Date.now() / 1000) + 86_400) + BigInt(CHROME_EPOCH_OFFSET)) * 1_000_000n
  const file = join(directory, profile, 'Network', 'Cookies')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR); INSERT INTO meta VALUES ('version', '24'); CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);`)
  db.prepare(`INSERT INTO cookies VALUES (?, ?, '', ?, '/', ${expiry}, 1, 1, 1)`).run(host, 'auth', encrypted)
  db.close()
  return file
}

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
    const { cookies } = readProfileCookies(new URL('https://www.pinterest.com/'), key, file)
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

test('a DPAPI-protected Chrome key is unwrapped by the injected helper', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-dpapi-test-'))
  try {
    const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
    const blob = randomBytes(32)
    writeChromeProfile(directory, { key, host: '.pinterest.com', value: 'session-token', encryptedKey: Buffer.concat([Buffer.from('DPAPI'), blob]).toString('base64') })
    const unwrapped = []
    const { cookies } = await readSelected('https://www.pinterest.com/', {
      root: directory,
      decryptWindowsKey: async encrypted => { unwrapped.push(encrypted); return key },
    })
    assert.equal(unwrapped.length, 1, '密钥只解一次')
    assert.deepEqual(unwrapped[0], blob, 'DPAPI 前缀要留给解密程序之前剥掉，程序只收裸密文')
    assert.equal(cookies.length, 1)
    assert.equal(cookies[0].value, 'session-token')
    // 没有注入解密程序时不能退回去调系统 API
    await assert.rejects(readSelected('https://www.pinterest.com/', { root: directory }), /DPAPI/)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('a v10-prefixed Chrome key needs no helper', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-v10-key-test-'))
  try {
    const key = pbkdf2Sync('secret', 'saltysalt', 1003, 16, 'sha1')
    writeChromeProfile(directory, { key, host: '.pinterest.com', value: 'session-token', encryptedKey: Buffer.concat([Buffer.from('v10'), key]).toString('base64') })
    const { cookies } = await readSelected('https://www.pinterest.com/', {
      root: directory,
      decryptWindowsKey: () => { throw new Error('v10 的密钥不该交给解密程序') },
    })
    assert.equal(cookies.length, 1)
    assert.equal(cookies[0].value, 'session-token')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

for (const selected of ['Default', 'Profile 1']) {
  test(`imports only ${selected} even when another profile has more cookies`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'chrome-profile-test-'))
    try {
      const key = randomBytes(32)
      const other = selected === 'Default' ? 'Profile 1' : 'Default'
      const profileState = { last_used: selected, last_active_profiles: [other], info_cache: { Default: { name: 'Personal' }, 'Profile 1': { name: 'Work' } } }
      writeChromeProfile(directory, { key, host: '.example.com', value: 'selected-session', profile: selected, profileState, encryptedKey: Buffer.concat([Buffer.from('v10'), key]).toString('base64') })
      const file = writeChromeProfile(directory, { key, host: '.example.com', value: 'other-session', profile: other })
      const db = new DatabaseSync(file)
      db.exec("INSERT INTO cookies SELECT host_key, 'extra', value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies")
      db.close()
      const { cookies } = await readSelected('https://www.example.com/', { root: directory })
      assert.deepEqual(cookies.map(cookie => cookie.value), ['selected-session'])
      const choices = chromeProfileSummary(directory).profiles
      assert.equal(choices[0].name, profileState.info_cache[selected].name)
      const pinned = choices.find(item => item.name === profileState.info_cache[other].name).id
      const stateFile = join(directory, 'Local State')
      const metadata = JSON.parse(readFileSync(stateFile, 'utf8'))
      metadata.profile.last_used = other
      writeFileSync(stateFile, JSON.stringify(metadata))
      assert.equal((await readChromeCookies('https://www.example.com/', choices[0].id, { root: directory })).cookies[0].value, 'selected-session', '最近使用的配置变化不影响已确认的来源')
      assert.equal((await readChromeCookies('https://www.example.com/', pinned, { root: directory })).cookies[0].value, 'other-session')
      rmSync(join(directory, other), { recursive: true })
      assert.equal(await readChromeCookies('https://www.example.com/', pinned, { root: directory }), null)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
}

for (const unavailable of ['missing', 'no matching cookies', 'unreadable', 'undecryptable']) {
  test(`does not fall back to another profile when the selected store is ${unavailable}`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'chrome-profile-test-'))
    try {
      const key = randomBytes(32)
      writeChromeProfile(directory, { key, host: '.example.com', value: 'other-session', profileState: { last_used: 'Profile 1', info_cache: { Default: {}, 'Profile 1': {} } }, encryptedKey: Buffer.concat([Buffer.from('v10'), key]).toString('base64') })
      if (unavailable !== 'missing') {
        const file = writeChromeProfile(directory, { key: unavailable === 'undecryptable' ? randomBytes(32) : key, host: unavailable === 'no matching cookies' ? '.other.com' : '.example.com', value: 'selected-session', profile: 'Profile 1' })
        if (unavailable === 'unreadable') writeFileSync(file, 'not a database')
      }
      const profiles = chromeProfileSummary(directory).profiles
      const choice = profiles.find(item => item.name === 'Profile 1')
      if (unavailable === 'missing') {
        assert.equal(choice, undefined)
        assert.equal(await readChromeCookies('https://www.example.com/', 'no-longer-listed', { root: directory }), null)
      } else {
        const reading = readChromeCookies('https://www.example.com/', choice.id, { root: directory })
        if (unavailable === 'unreadable') await assert.rejects(reading)
        else assert.deepEqual(await reading, { cookies: [], skipped: unavailable === 'undecryptable' ? 1 : 0 })
      }
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
}

test('uses Default only when no last-used profile is recorded', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-profile-test-'))
  try {
    const key = randomBytes(32)
    writeChromeProfile(directory, { key, host: '.example.com', value: 'default-session', profileState: { last_active_profiles: ['Profile 1'], info_cache: { 'Profile 1': {} } }, encryptedKey: Buffer.concat([Buffer.from('v10'), key]).toString('base64') })
    writeChromeProfile(directory, { key, host: '.example.com', value: 'other-session', profile: 'Profile 1' })
    const { cookies } = await readSelected('https://www.example.com/', { root: directory })
    assert.deepEqual(cookies.map(cookie => cookie.value), ['default-session'])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('rejects invalid profile directories without falling back to Default', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-profile-test-'))
  try {
    const key = randomBytes(32)
    writeChromeProfile(directory, { key, host: '.example.com', value: 'default-session' })
    for (const lastUsed of ['', '.', '..', '../other', '..\\other', 'C:\\other', 'Profile\0', null, 42]) {
      writeFileSync(join(directory, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from('v10'), key]).toString('base64') }, profile: { last_used: lastUsed } }))
      assert.deepEqual(chromeProfileSummary(directory).profiles, [], String(lastUsed))
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('does not guess a profile when Local State is missing or malformed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-profile-test-'))
  try {
    const key = randomBytes(32)
    writeChromeProfile(directory, { key, host: '.example.com', value: 'default-session' })
    assert.throws(() => chromeProfileSummary(directory))
    writeFileSync(join(directory, 'Local State'), '{')
    assert.throws(() => chromeProfileSummary(directory))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('skips partitioned cookies instead of importing them as unpartitioned cookies', () => {
  const directory = mkdtempSync(join(tmpdir(), 'chrome-partition-test-'))
  try {
    const key = randomBytes(32)
    const file = writeChromeProfile(directory, { key, host: '.example.com', value: 'unpartitioned-session' })
    const db = new DatabaseSync(file)
    db.exec(`ALTER TABLE cookies ADD COLUMN top_frame_site_key TEXT NOT NULL DEFAULT '';
      ALTER TABLE cookies ADD COLUMN has_cross_site_ancestor INTEGER NOT NULL DEFAULT 0;
      INSERT INTO cookies SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, 'https://tenant-a.test', 0 FROM cookies;
      INSERT INTO cookies SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, 'https://tenant-b.test', 1 FROM cookies WHERE top_frame_site_key = '';`)
    db.close()
    const page = new URL('https://www.example.com/')
    assert.deepEqual(readProfileCookies(page, key, file).cookies.map(cookie => cookie.value), ['unpartitioned-session'])
    const partitionOnly = new DatabaseSync(file)
    partitionOnly.exec("DELETE FROM cookies WHERE top_frame_site_key = ''")
    partitionOnly.close()
    assert.deepEqual(readProfileCookies(page, key, file), { cookies: [], skipped: 0 })
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
