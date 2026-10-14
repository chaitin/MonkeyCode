/**
 * [INPUT]: 依赖 dpapi.ts、替身 spawn 与共享错误码。
 * [OUTPUT]: 验证密文经 stdin 传递、明文从 stdout 读回，以及失败一律带 chrome_import_unavailable。
 * [POS]: main 与随包 DPAPI 程序的进程边界回归；无窗口、超时与体积上限都在这里盯住。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ErrorCode, errorCode } from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const bin = '/opt/monkeyai-dpapi'

function fixture({ spawnError, binError } = {}) {
  const children = []
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    stdin = { written: [], on() {}, end: value => { this.stdin.written.push(value) } }
    killed = []
    kill(signal) { this.killed.push(signal); return true }
    reply(text, code = 0) { if (text) this.stdout.emit('data', Buffer.from(text)); this.close(code) }
    fail(text, code = 1) { if (text) this.stderr.emit('data', Buffer.from(text)); this.close(code) }
    close(code) { this.exitCode = code; this.emit('close', code) }
  }
  const spawn = (command, args, options) => {
    const child = new Child()
    child.command = command
    child.args = args
    child.options = options
    children.push(child)
    // spawn 的失败是异步报的：调用方要先把 error 处理器挂上
    if (spawnError) setImmediate(() => child.emit('error', spawnError))
    return child
  }
  const module = loadModule(join(desktop, 'dpapi.ts'), {
    'node:child_process': { spawn },
    './runtime-bin': { dpapiBin: () => { if (binError) throw binError; return bin } },
  })
  return { module, children }
}

test('sends the ciphertext on stdin and reads the plaintext back from stdout', async () => {
  const f = fixture()
  const pending = f.module.decryptDpapi(Buffer.from('ciphertext'))
  assert.equal(f.children.length, 1)
  const child = f.children[0]
  assert.equal(child.command, bin)
  assert.deepEqual(child.args, [])
  assert.equal(child.options.windowsHide, true, '无窗口的宿主不能再弹出一个控制台窗口')
  assert.deepEqual(child.stdin.written, [Buffer.from('ciphertext').toString('base64')], '密文只经 stdin，不进命令行')
  child.reply(`${Buffer.from('cleartext-key').toString('base64')}\n`)
  assert.deepEqual(await pending, Buffer.from('cleartext-key'))
})

test('reports a helper that exits non-zero with the shared error code', async () => {
  const f = fixture()
  const pending = f.module.decryptDpapi(Buffer.from('ciphertext'))
  f.children[0].fail('CryptUnprotectData failed: 数据无效\n', 1)
  await assert.rejects(pending, error => errorCode(error) === ErrorCode.chromeImportUnavailable && /CryptUnprotectData failed/.test(error.message))
})

test('reports a helper that cannot start', async () => {
  const failure = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  const f = fixture({ spawnError: failure })
  await assert.rejects(f.module.decryptDpapi(Buffer.from('ciphertext')), error => errorCode(error) === ErrorCode.chromeImportUnavailable && /ENOENT/.test(error.message))
})

test('reports a helper that is not there at all', async () => {
  // 开发版没跑 pnpm dpapi、安装包被裁掉 exe：这是最常见的失败，必须和"解开失败"一样带上错误码
  const f = fixture({ binError: new Error(`DPAPI helper is missing: ${bin} (run pnpm dpapi)`) })
  await assert.rejects(f.module.decryptDpapi(Buffer.from('ciphertext')), error => errorCode(error) === ErrorCode.chromeImportUnavailable && /DPAPI helper is missing/.test(error.message))
  assert.equal(f.children.length, 0, '程序都没找到就不该 spawn')
})

test('stops a helper that returns more data than expected', async () => {
  const f = fixture()
  const pending = f.module.decryptDpapi(Buffer.from('ciphertext'))
  f.children[0].stdout.emit('data', Buffer.alloc(64 * 1024 + 1, 0x41))
  await assert.rejects(pending, /more data than expected/)
  assert.deepEqual(f.children[0].killed, [undefined], '超限后要杀掉子进程')
})

test('reports a helper that does not return base64 plaintext', async () => {
  const f = fixture()
  const pending = f.module.decryptDpapi(Buffer.from('ciphertext'))
  f.children[0].reply('not base64 at all', 0)
  await assert.rejects(pending, error => errorCode(error) === ErrorCode.chromeImportUnavailable)
})

test('kills a helper that never answers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const pending = f.module.decryptDpapi(Buffer.from('ciphertext'))
  // 远大于任何合理的等待时间：超时必须自己收尾，不能把导入卡在这里
  t.mock.timers.tick(10 * 60_000)
  await assert.rejects(pending, /timed out/)
  assert.deepEqual(f.children[0].killed, [undefined], '超时后要杀掉子进程')
})

test('refuses an oversized ciphertext without spawning anything', async () => {
  const f = fixture()
  await assert.rejects(f.module.decryptDpapi(Buffer.alloc(1024 * 1024)), error => errorCode(error) === ErrorCode.chromeImportUnavailable)
  assert.equal(f.children.length, 0)
})
