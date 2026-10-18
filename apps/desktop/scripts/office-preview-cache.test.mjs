/**
 * [INPUT]: 依赖 Office 源字节缓存源码、临时文件与可控时钟。
 * [OUTPUT]: 验证指纹匹配、闲置过期、LRU 淘汰与临时文件延迟删除。
 * [POS]: 桌面 Office 缓存回归；不启动预览服务，不读取真实工作区文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// desktop 侧源字节缓存：path + 指纹为键，值是临时文件路径；TTL 过期或超配额时删文件。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const TTL = 10 * 60 * 1000

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'office-cache-'))
  const file = (name, contents = 'bytes') => { const path = join(dir, name); writeFileSync(path, contents); return path }
  return { module: loadModule(join(desktop, 'office-preview-cache.ts')), dir, file }
}

test('missing temporary files miss the cache and account removal clears live and retired bytes', () => {
  const f = fixture(), scope = { accountId: 'account-a', sessionId: 'session-a' }
  const key = f.module.officeCacheKey(scope, '/a.docx')
  const first = f.file('first.bin'), next = f.file('next.bin'), other = f.file('other.bin')
  f.module.cachePut(key, '1', first)
  f.module.cachePut(key, '2', next)
  f.module.cachePut(f.module.officeCacheKey({ ...scope, accountId: 'account-b' }, '/a.docx'), '1', other)
  f.module.cacheRemoveAccount('account-a')
  assert.equal(existsSync(first), false)
  assert.equal(existsSync(next), false)
  assert.equal(existsSync(other), true)
  rmSync(other)
  assert.equal(f.module.cacheGet(f.module.officeCacheKey({ ...scope, accountId: 'account-b' }, '/a.docx'), '1'), null)
})

test('returns a cached temp file only while the fingerprint matches', () => {
  const f = fixture()
  const temp = f.file('a.bin')
  f.module.cachePut('/a.docx', '10:111', temp)
  assert.equal(f.module.cacheGet('/a.docx', '10:111'), temp)
  assert.equal(f.module.cacheGet('/a.docx', '11:111'), null, 'a changed fingerprint misses')
  assert.equal(f.module.cacheGet('/b.docx', '10:111'), null)
})

test('replacing an entry keeps the previous temp file until swept past the grace period', () => {
  const f = fixture()
  const first = f.file('first.bin'), second = f.file('second.bin')
  f.module.cachePut('/a.docx', '10:1', first)
  f.module.cachePut('/a.docx', '11:2', second)
  // 并发的另一次上传可能还在读旧文件，不能立刻删
  assert.equal(existsSync(first), true)
  assert.equal(f.module.cacheGet('/a.docx', '11:2'), second)
  f.module.cacheSweep(Date.now() + f.module.CACHE_REPLACE_GRACE_MS + 1)
  assert.equal(existsSync(first), false)
})

test('sweep drops entries idle past the TTL and deletes their files', t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const f = fixture()
  const temp = f.file('old.bin')
  f.module.cachePut('/a.docx', '10:1', temp)
  t.mock.timers.tick(TTL - 1)
  f.module.cacheSweep()
  assert.equal(existsSync(temp), true, 'not yet expired')
  t.mock.timers.tick(2)
  f.module.cacheSweep()
  assert.equal(f.module.cacheGet('/a.docx', '10:1'), null)
  assert.equal(existsSync(temp), false)
})

test('a read refreshes the idle timer', t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const f = fixture()
  const temp = f.file('warm.bin')
  f.module.cachePut('/a.docx', '10:1', temp)
  t.mock.timers.tick(TTL - 1)
  f.module.cacheGet('/a.docx', '10:1')
  t.mock.timers.tick(2)
  f.module.cacheSweep()
  assert.equal(f.module.cacheGet('/a.docx', '10:1'), temp, 'the read reset the timer')
})

test('the LRU cap evicts the least recently used entry', () => {
  const f = fixture()
  const files = []
  for (let i = 0; i < 17; i++) files.push(f.file(`${i}.bin`))
  for (let i = 0; i < 17; i++) f.module.cachePut(`/f${i}.docx`, `${i}:1`, files[i])
  assert.equal(f.module.cacheGet('/f0.docx', '0:1'), null, 'the oldest entry is gone')
  f.module.cacheSweep(Date.now() + f.module.CACHE_REPLACE_GRACE_MS + 1)
  assert.equal(existsSync(files[0]), false)
  assert.equal(f.module.cacheGet('/f16.docx', '16:1'), files[16])
})
