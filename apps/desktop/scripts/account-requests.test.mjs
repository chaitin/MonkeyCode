/**
 * [INPUT]: 依赖实际账号 IPC 注册器与可观察的本机 runtime 代理。
 * [OUTPUT]: 验证知识库模型与上传请求通过账号白名单、执行方法拒绝以及业务错误信封保留。
 * [POS]: 远程工作台访问控制端账号业务的权限回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url), ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/account-requests.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  let handler, reply = { data: { balance: '100' } }
  const calls = [], sender = {}
  const dependencies = {
    './ipc': { text: value => { if (typeof value !== 'string') throw Error('invalid_request'); return value }, handle: (_name, validate, run) => { handler = (...args) => run({ sender }, ...validate(args)) } },
    './runtime': { accountRuntimeRequest: async (...args) => { calls.push(args); if (reply instanceof Error) throw reply; return reply } },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => dependencies[name] ?? require(name), module.exports, module)
  module.exports.setupAccountRequests()
  return { call: (...args) => handler(...args), calls, sender, reply: value => { reply = value } }
}

test('billing and connector authorization use the controller account with the original sender', async () => {
  const f = fixture()
  assert.deepEqual(await f.call('_monkeyai/billing/account', {}), { result: { data: { balance: '100' } } })
  await f.call('_monkeyai/resources/connectors/authorize', { id: 'connector' })
  assert.deepEqual(f.calls.map(call => [call[0] === f.sender, call[1]]), [[true, '_monkeyai/billing/account'], [true, '_monkeyai/resources/connectors/authorize']])
})

test('知识库视觉模型查询与文件上传通过控制端账号 IPC', async () => {
  const f = fixture()
  const scope = { id: 'kb', userId: 'owner', serverUrl: 'https://server.test' }
  const input = { file_name: 'sample.pdf', data_base64: 'UERG', upload_key: 'a'.repeat(32) }
  await f.call('_monkeyai/kb/imports/models', scope)
  await f.call('_monkeyai/kb/imports/upload', { ...scope, input })
  assert.deepEqual(f.calls, [
    [f.sender, '_monkeyai/kb/imports/models', scope],
    [f.sender, '_monkeyai/kb/imports/upload', { ...scope, input }],
  ])
})

test('the account proxy cannot execute sessions, read gateway secrets or administer local devices', () => {
  const f = fixture()
  for (const method of ['session/new', '_monkeyai/auth/logout', '_monkeyai/gateway/image-model', '_monkeyai/device/remote/set', '_monkeyai/config/mcp/set', '_monkeyai/resources/skills/import', 'https://other.test']) {
    assert.throws(() => f.call(method, {}), /invalid_request/)
  }
  assert.equal(f.calls.length, 0)
})

test('RPC conflict and reason fields survive IPC instead of becoming generic Electron errors', async () => {
  const f = fixture()
  f.reply(Object.assign(new Error('Conflict'), { code: -32600, data: { reason: 'etag_mismatch' } }))
  assert.deepEqual(await f.call('_monkeyai/resources/connectors/credentials/update', {}), { error: { code: -32600, message: 'Conflict', data: { reason: 'etag_mismatch' } } })
})
