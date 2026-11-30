/**
 * [INPUT]: 依赖配对主进程模块、IPC 与运行时替身。
 * [OUTPUT]: 验证四个通道的参数校验与 runtime 方法映射，批准失败时由宿主提取可跨 IPC 的原因码。
 * [POS]: 主进程配对入口的权限与参数边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(
  readFileSync(new URL('../src/main/pairing.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

const pairingId = '00000000-0000-4000-8000-00000000000a'

function fixture(approvalError) {
  const handlers = new Map()
  const calls = []
  const ipc = {
    none: () => [],
    text: (value, error, max = 4096) => {
      if (typeof value !== 'string' || !value || value.length > max) throw new Error(error)
      return value
    },
    handle: (name, validate, fn) => handlers.set(name, (event, ...args) => fn(event, ...validate(args))),
  }
  const runtime = {
    runtimeReasonError: error => new Error(error.data.reason),
    localRuntimeRequest: async (_sender, method, params) => {
      calls.push({ method, params })
      if (method === 'approve' && approvalError) throw approvalError
      if (method === 'create') return { pairingId, secret: 's', qrPayload: 'p', expiresIn: 60 }
      return {}
    },
  }
  const methods = {
    pairingCreate: { name: 'create' },
    pairingStatus: { name: 'status' },
    pairingApprove: { name: 'approve' },
    pairingCancel: { name: 'cancel' },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(
    name => {
      if (name === './ipc') return ipc
      if (name === './runtime') return runtime
      if (name === '@monkeyai/protocol') return { ErrorCode: { invalidRequest: 'invalidRequest' } }
      if (name === '@monkeyai/protocol/methods') return { MONKEYAI_METHODS: methods }
      return require(name)
    },
    module.exports,
    module,
  )
  return { handlers, calls, setup: module.exports.setupPairing }
}

test('四个通道映射到对应的 runtime 方法', async () => {
  const { handlers, calls, setup } = fixture()
  setup()
  await handlers.get('pairing:create')({ sender: {} })
  await handlers.get('pairing:status')({ sender: {} }, pairingId)
  await handlers.get('pairing:approve')({ sender: {} }, pairingId, 'ABCD-EFGH')
  await handlers.get('pairing:cancel')({ sender: {} }, pairingId)
  assert.deepEqual(calls.map(call => call.method), ['create', 'status', 'approve', 'cancel'])
  assert.deepEqual(calls[1].params, { pairingId })
  assert.deepEqual(calls[2].params, { pairingId, userCode: 'ABCD-EFGH' })
})

test('配对码不符时 IPC 保留可翻译的原因', async () => {
  const { handlers, setup } = fixture({ message: 'Invalid request', data: { reason: 'invalid_user_code' } })
  setup()
  await assert.rejects(handlers.get('pairing:approve')({ sender: {} }, pairingId, 'ABCD-EFGH'), { message: 'invalid_user_code' })
})

test('非法配对 id 与配对码不触达 runtime', async () => {
  const { handlers, calls, setup } = fixture()
  setup()
  assert.throws(() => handlers.get('pairing:status')({ sender: {} }, 'not-a-uuid'), /invalidRequest/)
  assert.throws(() => handlers.get('pairing:status')({ sender: {} }, pairingId.toUpperCase()), /invalidRequest/)
  assert.throws(() => handlers.get('pairing:approve')({ sender: {} }, pairingId, 'abcd-efgh'), /invalidRequest/)
  assert.throws(() => handlers.get('pairing:approve')({ sender: {} }, pairingId, 'ABCDEFGH'), /invalidRequest/)
  assert.equal(calls.length, 0)
})
